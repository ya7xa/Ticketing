// Fills an EMPTY PostgreSQL database with tickets and measures the busiest requests.
//   DATABASE_URL=postgres://... TICKETS=100000 npm run loadtest
import autocannon from 'autocannon'
import { buildApp } from '../server/app.ts'
import { loadConfig } from '../server/config.ts'
import { openDb } from '../server/db.ts'
import { hashToken, newToken } from '../server/security.ts'

const N = Number(process.env.TICKETS ?? 100_000), CONNECTIONS = Number(process.env.CONNECTIONS ?? 50)
const c = loadConfig({ LOG_LEVEL: 'silent', RATE_LIMIT: '100000000', COMPANIES: 'many' })
if (!c.DATABASE_URL) throw new Error('Set DATABASE_URL to an empty test database')
const db = await openDb(c)
if ((await db.query('SELECT 1 FROM users LIMIT 1')).length) throw new Error('This database is not empty. Use a separate one for load tests.')
// Ten companies share the tickets equally, so the test covers the per-company limits too.
await db.query(`INSERT INTO orgs (name, slug) SELECT 'Company ' || g, 'company' || g FROM generate_series(1, 10) g`)
await db.query(`INSERT INTO users (name, email, role, handle, password_hash, org_id) SELECT 'Agent ' || g, 'agent' || g || '@example.com', 'agent', 'agent' || g, 'x', (SELECT id FROM orgs WHERE slug = 'company' || 1 + g % 10) FROM generate_series(1, 100) g`)
await db.query(`INSERT INTO projects (key, name, org_id) SELECT 'P' || g, 'Project ' || g, (SELECT id FROM orgs WHERE slug = 'company' || g) FROM generate_series(1, 10) g`)
await db.query(`INSERT INTO project_members (project_id, user_id, org_id, role) SELECT p.id, u.id, p.org_id, 'owner' FROM projects p JOIN users u ON u.org_id = p.org_id`)
await db.query(`WITH p AS (SELECT array_agg(id ORDER BY key) a, array_agg(key ORDER BY key) k, array_agg(org_id ORDER BY key) o FROM projects),
    u AS (SELECT org_id, array_agg(id) a FROM users GROUP BY org_id)
  INSERT INTO issues (org_id, project_id, key, type, title, description, status, priority, assignee_id, reporter_id, rank, created_at, updated_at, resolved_at)
  SELECT p.o[1 + g % 10], p.a[1 + g % 10], p.k[1 + g % 10] || '-' || g, (ARRAY['task','bug','request','incident'])[1 + g % 4],
    (ARRAY['Printer offline','VPN drops','Invoice error','New laptop','Password reset'])[1 + g / 10 % 5] || ' ' || md5(g::text), repeat('Details of the problem. ', 10),
    CASE WHEN g % 10 < 7 THEN 'done' ELSE (ARRAY['todo','progress','review'])[g % 10 - 6] END, (ARRAY['urgent','high','medium','low'])[1 + g / 7 % 4],
    u.a[1 + g / 10 % 10], u.a[1 + g / 30 % 10], g, now() - g * interval '1 minute', now() - g * interval '1 minute', CASE WHEN g % 10 < 7 THEN now() - g * interval '1 minute' END
  FROM generate_series(1, $1::int) g CROSS JOIN p JOIN u ON u.org_id = p.o[1 + g % 10]`, [N])
await db.query('UPDATE projects SET next_number = $1', [N + 1])
await db.query('VACUUM ANALYZE')
const token = newToken()
const [u] = await db.query('SELECT u.id FROM users u JOIN projects p ON p.org_id = u.org_id AND p.key = $1 LIMIT 1', ['P1'])
await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(token), u.id])
const [p] = await db.query(`SELECT id FROM projects WHERE key = 'P1'`)
const [i] = await db.query('SELECT key FROM issues WHERE project_id = $1 LIMIT 1', [p.id])
const { app } = await buildApp(db, c)
const url = await app.listen({ port: 0, host: '127.0.0.1' })
const headers = { cookie: `session=${token}`, 'x-requested-with': 'app', 'content-type': 'application/json' }
console.log(`${N.toLocaleString('en')} tickets in 10 companies, ${CONNECTIONS} requests at once`)
for (const [name, path, body] of [
  ['Board', `/api/board?project=${p.id}`], ['List', `/api/issues?project=${p.id}`], ['Search, two words', '/api/issues?q=invoice+a1'], ['Search, 1 in 5 match', '/api/issues?q=printer'],
  ['Open a ticket', `/api/issues/${i.key}`], ['Owner overview', '/api/overview'], ['Reports', `/api/stats?project=${p.id}`], ['Create a ticket', '/api/issues', { projectId: p.id, title: 'Load test' }],
] as [string, string, object?][]) {
  const r = await autocannon({ url: url + path, connections: CONNECTIONS, duration: 5, headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })
  console.log(`${name.padEnd(22)} ${String(Math.round(r.requests.average)).padStart(6)} per second   middle ${r.latency.p50} ms   slowest 1% ${r.latency.p99} ms   errors ${r.non2xx + r.errors}`)
}
await app.close()
await db.close()
