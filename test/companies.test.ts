import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PASSWORD, start } from './helpers.ts'

let s: Awaited<ReturnType<typeof start>>
let a: Awaited<ReturnType<typeof s.follow>>, b: typeof a // admins of two companies
let aProject = '', bProject = '', bOrg = '', aTicket: any, aFile = '', aHook = ''
before(async () => {
  s = await start({ COMPANIES: 'many' })
  a = await s.join('Ali', 'admin')
  await s.admin('POST', '/api/companies', { company: 'Beta', slug: 'beta', projectKey: 'HD', projectName: 'Beta desk', adminName: 'Badr', adminEmail: 'badr@example.com' })
  b = await s.follow('badr@example.com')
  aProject = s.projectId
  const boot = (await b('GET', '/api/bootstrap')).body
  bProject = boot.projects[0].id
  bOrg = boot.org.id
  aTicket = (await a('POST', '/api/issues', { projectId: aProject, title: 'Acme secret' })).body
  await a('POST', `/api/issues/${aTicket.key}/comments`, { body: 'Acme comment' })
  aFile = (await a('POST', `/api/issues/${aTicket.key}/attachments`, '--x\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\n\r\nhi\r\n--x--\r\n', { 'content-type': 'multipart/form-data; boundary=x' })).body.id
  await a('POST', '/api/webhooks', { url: 'https://example.com/hook' })
  aHook = (await a('GET', '/api/webhooks')).body[0].id
})
after(() => s.stop())

test('a company sees none of another company’s data, by any route', async () => {
  assert.deepEqual((await b('GET', '/api/issues')).body.items, [])
  assert.deepEqual((await b('GET', '/api/issues?q=secret')).body.items, [])
  assert.deepEqual((await b('GET', `/api/issues?project=${aProject}`)).body.items, [])
  assert.equal((await b('GET', `/api/board?project=${aProject}`)).body.todo.total, 0)
  assert.equal((await b('GET', `/api/stats?project=${aProject}`)).body.open, 0)
  assert.equal((await b('GET', `/api/issues/${aTicket.key}`)).status, 404)
  assert.equal((await b('GET', `/api/attachments/${aFile}`)).status, 404)
  assert.deepEqual((await b('GET', '/api/webhooks')).body, [])
  const boot = (await b('GET', '/api/bootstrap')).body
  assert.deepEqual(boot.users.map((u: any) => u.name), ['Badr'])
  assert.deepEqual(boot.projects.map((p: any) => p.name), ['Beta desk'])
  assert.ok(!JSON.stringify((await b('GET', '/api/logs')).body).includes('ali@example.com'))
})

test('a company cannot change another company’s data', async () => {
  assert.equal((await b('POST', '/api/issues', { projectId: aProject, title: 'x' })).status, 404)
  assert.equal((await b('POST', '/api/issues', { projectId: bProject, title: 'x', assigneeId: a.id })).body.error, 'bad_assignee')
  assert.equal((await b('PATCH', `/api/issues/${aTicket.key}`, { version: 1, title: 'x' })).status, 404)
  assert.equal((await b('POST', `/api/issues/${aTicket.key}/comments`, { body: 'x' })).status, 404)
  assert.equal((await b('DELETE', `/api/issues/${aTicket.key}`)).status, 404)
  assert.equal((await b('PATCH', `/api/projects/${aProject}`, { name: 'x' })).status, 404)
  assert.equal((await b('PUT', `/api/projects/${aProject}/members/${b.id}`, { role: 'owner' })).status, 404)
  assert.equal((await b('PUT', `/api/projects/${bProject}/members/${a.id}`, { role: 'owner' })).status, 404)
  assert.equal((await b('DELETE', `/api/users/${a.id}`)).status, 404)
  assert.equal((await b('PATCH', `/api/users/${a.id}`, { active: false })).status, 404)
  assert.equal((await b('POST', `/api/users/${a.id}/link`)).status, 404)
  await b('DELETE', `/api/webhooks/${aHook}`)
  assert.equal((await a('GET', '/api/webhooks')).body.length, 1)
  assert.equal((await b('POST', '/api/users', { name: 'P', email: 'p@example.com', role: 'platform' })).status, 400)
})

test('both companies can use the same ticket number', async () => {
  const t = (await b('POST', '/api/issues', { projectId: bProject, title: 'Beta ticket' })).body
  assert.equal(t.key, aTicket.key)
  assert.equal((await a('GET', `/api/issues/${t.key}`)).body.issue.title, 'Acme secret')
  assert.equal((await b('GET', `/api/issues/${t.key}`)).body.issue.title, 'Beta ticket')
})

test('the database itself blocks a query that forgets the company', async () => {
  const q = s.db.as({ orgId: bOrg, id: b.id, role: 'admin' })
  for (const t of ['issues', 'comments', 'activity', 'attachments', 'projects', 'users', 'webhooks', 'audit_log', 'project_members', 'sprints', 'issue_people', 'notifications'])
    assert.equal((await q.query(`SELECT count(*) AS n FROM ${t} WHERE org_id <> $1`, [bOrg]))[0].n, 0, t)
  assert.equal((await q.query(`UPDATE issues SET title = 'hacked' WHERE org_id <> $1 RETURNING id`, [bOrg])).length, 0)
  await assert.rejects(q.query('INSERT INTO projects (org_id, key, name) VALUES ($1, $2, $3)', [s.orgId, 'EVIL', 'x']), /row-level security/)
  for (const sql of ['SELECT * FROM orgs', 'SELECT token_hash FROM sessions', 'DELETE FROM audit_log', `UPDATE audit_log SET ip = ''`, 'SELECT payload FROM jobs', 'SELECT password_hash FROM users', 'SELECT secret FROM webhooks', 'SELECT * FROM login_codes', 'SELECT token_hash FROM password_links']) await assert.rejects(q.query(sql), /permission denied/, sql)
  // The limit ends with the request: the next plain query is not stuck in the company.
  assert.equal((await s.db.query('SELECT count(*) AS n FROM orgs'))[0].n, 2)
})

test('every table that holds company data is protected', async () => {
  const open = await s.db.query(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
    WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT c.relrowsecurity`)
  assert.deepEqual(open, [])
})

test('only platform admins manage companies', async () => {
  assert.equal((await a('GET', '/api/companies')).status, 403)
  assert.equal((await a('POST', `/api/companies/${bOrg}/open`)).status, 403)
  assert.equal((await a('PATCH', `/api/companies/${bOrg}`, { active: false })).status, 403)
  const list = (await s.admin('GET', '/api/companies')).body
  assert.deepEqual(list.map((c: any) => [c.name, c.users, c.tickets]), [['Acme', 1, 1], ['Beta', 1, 1]])
})

test('a platform admin can open any company, and the company sees it in its log', async () => {
  await s.admin('POST', '/api/companies/close')
  assert.equal((await s.admin('GET', '/api/issues')).status, 403)
  await s.admin('POST', `/api/companies/${bOrg}/open`)
  assert.equal((await s.admin('GET', '/api/issues')).body.items[0].title, 'Beta ticket')
  const log = (await b('GET', '/api/logs')).body.items
  assert.equal(log[0].action, 'support_opened')
  assert.ok(!(await a('GET', '/api/logs')).body.items.some((l: any) => l.target === 'Beta'))
  await s.admin('POST', '/api/companies/close')
})

test('logs record sign-ins, failures and admin changes, and can be searched', async () => {
  const c = s.client()
  await c('POST', '/api/login', { email: 'ali@example.com', password: 'wrong' })
  await s.login('ali@example.com', PASSWORD, c)
  await a('PATCH', `/api/projects/${aProject}`, { portal: false })
  const actions = async (q: string) => (await a('GET', `/api/logs?${q}`)).body.items.map((l: any) => l.action)
  assert.deepEqual((await actions('group=signin')).slice(0, 2), ['login', 'login_failed'])
  assert.equal((await actions('group=admin'))[0], 'project_updated')
  assert.ok((await actions('q=ALI@')).includes('login_failed'))
  const agent = await s.join('Agnes', 'agent', a, aProject)
  assert.equal((await agent('GET', '/api/logs')).status, 403)
  const all = (await s.admin('GET', '/api/logs')).body.items
  assert.ok(all.some((l: any) => l.company === 'Acme') && all.some((l: any) => l.company === 'Beta'))
})

test('suspending a company signs its people out at once', async () => {
  const { token } = (await b('POST', '/api/tokens', { name: 't' })).body
  await s.admin('PATCH', `/api/companies/${bOrg}`, { active: false })
  assert.equal((await b('GET', '/api/issues')).status, 401)
  assert.equal((await s.client()('GET', '/api/issues', undefined, { authorization: `Bearer ${token}` })).status, 401)
  assert.equal((await s.client()('POST', '/api/login', { email: 'badr@example.com', password: PASSWORD })).status, 401)
  await s.admin('PATCH', `/api/companies/${bOrg}`, { active: true })
  assert.equal((await b('GET', '/api/issues')).status, 200)
})
