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
  const { app, issues } = await buildApp(db, c)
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
  const admin = client()
  await admin('POST', '/api/setup', { name: 'Amal', email: 'amal@example.com', password: PASSWORD, company: 'Acme', slug: 'acme', projectKey: 'HD', projectName: 'Help desk' })
  const boot = (await admin('GET', '/api/bootstrap')).body
  const follow = async (link: string) => {
    const c = client()
    await c('POST', '/api/reset', { token: link.split('#reset-')[1], password: PASSWORD })
    return Object.assign(c, { id: (await c('GET', '/api/bootstrap')).body.user.id as string })
  }
  const join = async (name: string, role: string, by = admin) =>
    follow((await by('POST', '/api/users', { name, email: `${name.toLowerCase()}@example.com`, role })).body.link)
  return { app, db, c, issues, admin, client, join, follow, orgId: boot.org.id as string, projectId: boot.projects[0].id as string, adminId: boot.user.id as string, stop: async () => { await app.close(); await db.close() } }
}
