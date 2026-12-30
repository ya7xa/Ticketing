import { readFileSync, readdirSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'
import type { Config } from './config.ts'

export interface Queryable {
  /** Always pass values through `params`. Never build SQL from user input. */
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>
}
export interface Tenant extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>
}
/** Who a request is for. The database uses it to decide which rows exist for them. */
export interface Scope { orgId: string; id: string; role: string }
/** Queries on Db itself see everything: use them only for sign-in, platform admin and background work. */
export interface Db extends Tenant {
  /** Queries limited by the database to what this person may see. Everything done for a person goes through this. */
  as(who: Scope): Tenant
  close(): Promise<void>
  kind: 'postgres' | 'embedded'
}

function enter(who?: Scope) {
  if (who === undefined) return ''
  if (!/^[0-9a-f-]{36}$/.test(who.orgId) || !/^[0-9a-f-]{36}$/.test(who.id) || !/^(admin|agent|requester)$/.test(who.role)) throw new Error('Bad scope')
  return `SET LOCAL ROLE tadhkira_tenant; SET LOCAL app.org = '${who.orgId}'; SET LOCAL app.uid = '${who.id}'; SET LOCAL app.access = '${who.role}';`
}
type Tx = Tenant['tx']
const tenant = (tx: Tx): Tenant => ({ tx, query: (sql, params) => tx((q) => q.query(sql, params)) })

// Dates without a time stay plain "YYYY-MM-DD" strings; bigints (ids, counts) become numbers.
pg.types.setTypeParser(1082, (v) => v)
pg.types.setTypeParser(20, Number)

export async function openDb(c: Pick<Config, 'DATABASE_URL' | 'DB_POOL' | 'DATA_DIR'>): Promise<Db> {
  const db = c.DATABASE_URL ? openPostgres(c.DATABASE_URL, c.DB_POOL) : await openEmbedded(c.DATA_DIR)
  await migrate(db)
  return db
}

function openPostgres(url: string, max: number): Db {
  const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 15_000 })
  pool.on('error', () => {}) // a dropped idle connection is replaced on the next query
  const tx = (who?: Scope): Tx => async (fn) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN;' + enter(who))
      const out = await fn({ query: async (sql, params) => (await client.query(sql, params)).rows })
      await client.query('COMMIT')
      return out
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
  }
  return {
    kind: 'postgres',
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    tx: tx(), as: (who) => tenant(tx(who)),
    close: () => pool.end(),
  }
}

async function openEmbedded(dir: string): Promise<Db> {
  const memory = dir === 'memory://'
  if (!memory) mkdirSync(dir, { recursive: true })
  const lite = await PGlite.create({ dataDir: memory ? dir : join(dir, 'db'), parsers: { 1082: (v) => v, 20: Number } })
  const tx = (who?: Scope): Tx => (fn) => lite.transaction(async (t) => {
    if (who !== undefined) await t.exec(enter(who))
    return fn({ query: async (sql, params) => (await t.query<any>(sql, params as any[])).rows })
  })
  return {
    kind: 'embedded',
    query: async (sql, params) => (await lite.query<any>(sql, params as any[])).rows,
    tx: tx(), as: (who) => tenant(tx(who)),
    close: () => lite.close(),
  }
}

/** Runs each file in migrations/ once, in name order. Never edit a file that has shipped: add a new one. */
async function migrate(db: Db) {
  const dir = join(import.meta.dirname, 'migrations')
  await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(724001)')
    await q.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    const done = new Set((await q.query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name))
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue
      const statements = readFileSync(join(dir, name), 'utf8').split(/;\s*$/m).filter((s) => s.trim())
      for (const s of statements) await q.query(s)
      await q.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name])
    }
  })
}
