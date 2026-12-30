import pg from 'pg'
import { buildApp } from '../server/app.ts'
import { loadConfig } from '../server/config.ts'
import { openDb } from '../server/db.ts'

export const PASSWORD = 'correct horse battery'

/** A fresh server per test file. Set TEST_DATABASE_URL to run on PostgreSQL; its data is wiped. */
export async function start(env: Record<string, string> = {}) {
  const url = process.env.TEST_DATABASE_URL
  if (url) {
    const cl = new pg.Client(url)
    await cl.connect()
    await cl.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    await cl.end()
  }
  const c = loadConfig({ DATA_DIR: 'memory://', DATABASE_URL: url, LOG_LEVEL: 'silent', ...env })
  const db = await openDb(c)
  const { app, issues, files } = await buildApp(db, c)
  let n = 0
  const client = () => {
    let cookie = ''
    const ip = `10.0.0.${++n}` // rate limits are per address
    const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await app.inject({ method: method as any, url, payload: body as any, remoteAddress: ip, headers: { 'x-requested-with': 'app', ...(cookie && { cookie }), ...headers } })
      const set = r.headers['set-cookie']
      if (set) cookie = String(set).split(';')[0]!
      return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body, headers: r.headers }
    }
    return Object.assign(call, { cookie: () => cookie })
  }
  /** Reads what the system emailed, as the person would. */
  const inbox = async (to: string) => (await db.query(`SELECT payload FROM jobs WHERE kind = 'mail' AND payload->>'to' = $1 ORDER BY id DESC`, [to])).map((r) => r.payload as { subject: string; text: string; messageId?: string })
  const codeFor = async (to: string) => (await inbox(to)).map((m) => m.text.match(/^(\d{6})\n/)?.[1]).find(Boolean)!
  const linkFor = async (to: string) => (await inbox(to)).map((m) => m.text.match(/#reset-([0-9a-f]{64})/)?.[1]).find(Boolean)!
  const login = async (email: string, password = PASSWORD, c = client()) => {
    const r = await c('POST', '/api/login', { email, password })
    if (r.status !== 200) return Object.assign(c, { result: r })
    return Object.assign(c, { result: await c('POST', '/api/login/code', { challenge: r.body.challenge, code: await codeFor(email) }) })
  }
  const setupBody = { name: 'Amal', email: 'amal@example.com', password: PASSWORD, company: 'Acme', slug: 'acme', projectKey: 'HD', projectName: 'Help desk' }
  const admin = client()
  const { challenge } = (await admin('POST', '/api/setup/code', { email: setupBody.email })).body
  await admin('POST', '/api/setup', { ...setupBody, challenge, code: await codeFor(setupBody.email) })
  const boot = (await admin('GET', '/api/bootstrap')).body
  const projectId = boot.projects[0].id as string
  const follow = async (email: string) => {
    const c = client()
    await c('POST', '/api/reset', { token: await linkFor(email), password: PASSWORD })
    return Object.assign(c, { id: (await c('GET', '/api/bootstrap')).body.user.id as string })
  }
  /** Invites someone, who then accepts. `team` adds them to a project; null leaves them outside every project. */
  const join = async (name: string, role: string, by = admin, team: string | null = projectId, as = 'member') => {
    const email = `${name.toLowerCase()}@example.com`
    await by('POST', '/api/users', { name, email, role })
    const c = await follow(email)
    if (role === 'agent' && team) await by('PUT', `/api/projects/${team}/members/${c.id}`, { role: as })
    return c
  }
  return { app, db, c, issues, files, admin, client, join, follow, login, inbox, codeFor, linkFor, orgId: boot.org.id as string, projectId, adminId: boot.user.id as string, stop: async () => { await app.close(); await db.close() } }
}
