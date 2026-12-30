import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PASSWORD, start } from './helpers.ts'

let s: Awaited<ReturnType<typeof start>>
let boss: Awaited<ReturnType<typeof s.join>>, agent: typeof boss, sara: typeof agent, omar: typeof agent
before(async () => {
  s = await start()
  boss = await s.join('Boss', 'admin')
  agent = await s.join('Agent', 'agent')
  sara = await s.join('Sara', 'requester')
  omar = await s.join('Omar', 'requester')
})
after(() => s.stop())
const make = async (who: any, title: string, extra = {}) => (await who('POST', '/api/issues', { projectId: s.projectId, title, ...extra })).body

test('setup works once only', async () => {
  const c = s.client()
  assert.equal((await c('POST', '/api/setup/code', { email: 'x@example.com' })).status, 403)
  assert.equal((await c('POST', '/api/setup', { name: 'X', email: 'x@example.com', password: PASSWORD, company: 'X', slug: 'xx', projectKey: 'XX', projectName: 'X', challenge: 'a'.repeat(64), code: '000000' })).status, 403)
})

test('signed-out visitors get nothing', async () => {
  const c = s.client()
  for (const u of ['/api/issues', '/api/board', '/api/stats', '/api/issues/HD-1', '/api/tokens', '/api/webhooks']) assert.equal((await c('GET', u)).status, 401, u)
  const b = (await c('GET', '/api/bootstrap')).body
  assert.deepEqual([b.user, b.users, b.projects], [null, [], []])
})

test('writes without the app header are refused (CSRF)', async () => {
  const r = await s.app.inject({ method: 'POST', url: '/api/issues', headers: { cookie: s.admin.cookie() }, payload: { projectId: s.projectId, title: 'x' } })
  assert.equal(r.statusCode, 403)
})

test('session cookie is HttpOnly and SameSite, and only its hash is stored', async () => {
  const c = await s.login('amal@example.com'), r = c.result
  assert.match(String(r.headers['set-cookie']), /HttpOnly; SameSite=Lax/)
  const token = c.cookie().split('=')[1]
  assert.equal((await s.db.query('SELECT 1 FROM sessions WHERE token_hash = $1', [token])).length, 0)
  await c('POST', '/api/logout')
  const old = await s.app.inject({ url: '/api/issues', headers: { cookie: `session=${token}` } })
  assert.equal(old.statusCode, 401)
})

test('requesters see only their own tickets and never internal notes', async () => {
  const t = await make(sara, 'My laptop is slow', { priority: 'high', assigneeId: agent.id, status: 'done', labels: ['x'] })
  assert.deepEqual([t.status, t.assigneeId, t.labels], ['todo', null, []], 'staff-only fields are ignored')
  await agent('POST', `/api/issues/${t.key}/comments`, { body: 'secret note', internal: true })
  await agent('POST', `/api/issues/${t.key}/comments`, { body: 'public reply' })
  const mine = (await sara('GET', `/api/issues/${t.key}`)).body
  assert.deepEqual(mine.comments.map((c: any) => c.body), ['public reply'])
  assert.deepEqual(mine.activity, [])
  assert.equal((await agent('GET', `/api/issues/${t.key}`)).body.comments.length, 2)
  assert.equal((await omar('GET', `/api/issues/${t.key}`)).status, 404)
  assert.equal((await omar('POST', `/api/issues/${t.key}/comments`, { body: 'hi' })).status, 404)
  assert.equal((await omar('GET', '/api/issues?q=laptop')).body.items.length, 0)
  assert.equal((await omar('GET', `/api/issues?reporter=${sara.id}`)).body.items.length, 0)
  assert.equal((await sara('PATCH', `/api/issues/${t.key}`, { version: 1, title: 'x' })).status, 403)
  assert.equal((await sara('POST', `/api/issues/${t.key}/move`, { status: 'done', afterKey: null })).status, 403)
  assert.equal((await sara('GET', '/api/stats')).status, 403)
  const seen = (await sara('GET', '/api/bootstrap')).body
  assert.ok(seen.users.every((u: any) => !u.email))
  assert.ok(!seen.users.some((u: any) => u.name === 'Omar'), 'requesters do not see each other')
})

test('requesters cannot use projects that are not open to them', async () => {
  const p = (await s.admin('POST', '/api/projects', { key: 'INT', name: 'Internal' })).body
  assert.equal((await sara('POST', '/api/issues', { projectId: p.id, title: 'x' })).status, 404)
  assert.ok(!(await sara('GET', '/api/bootstrap')).body.projects.some((x: any) => x.key === 'INT'))
})

test('agents cannot use admin functions', async () => {
  for (const [m, u, b] of [['POST', '/api/users', { name: 'a', email: 'a@b.co', role: 'admin' }], ['PATCH', `/api/users/${agent.id}`, { role: 'admin' }], ['POST', '/api/projects', { key: 'ZZ', name: 'z' }], ['GET', '/api/webhooks'], ['GET', '/api/settings'], ['GET', '/api/logs'], ['DELETE', `/api/users/${sara.id}`]] as const)
    assert.equal((await agent(m, u, b)).status, 403, u)
})

test('two people editing at once: the second is told, not overwritten', async () => {
  const t = await make(agent, 'Edit me')
  assert.equal((await agent('PATCH', `/api/issues/${t.key}`, { version: t.version, title: 'First' })).status, 200)
  assert.equal((await s.admin('PATCH', `/api/issues/${t.key}`, { version: t.version, title: 'Second' })).status, 409)
  const d = (await agent('GET', `/api/issues/${t.key}`)).body
  assert.equal(d.issue.title, 'First')
  assert.ok(d.activity.some((a: any) => a.field === 'title' && a.from === 'Edit me' && a.to === 'First'))
})

test('board order survives moves, including many into the same gap', async () => {
  const p = (await s.admin('POST', '/api/projects', { key: 'ORD', name: 'Order' })).body.id
  await s.admin('PUT', `/api/projects/${p}/members/${agent.id}`, { role: 'member' })
  const k: string[] = []
  for (const n of ['a', 'b', 'c']) k.unshift((await agent('POST', '/api/issues', { projectId: p, title: n })).body.key)
  const order = async (st = 'todo') => (await agent('GET', `/api/board?project=${p}`)).body[st].items.map((i: any) => i.key)
  assert.deepEqual(await order(), k)
  for (let i = 0; i < 60; i++) {
    const now = await order()
    assert.equal((await agent('POST', `/api/issues/${now[2]}/move`, { status: 'todo', afterKey: now[0] })).status, 200)
    assert.deepEqual(await order(), [now[0], now[2], now[1]])
  }
  const [x] = await order()
  const done = (await agent('POST', `/api/issues/${x}/move`, { status: 'done', afterKey: null })).body
  assert.ok(done.resolvedAt)
  assert.equal((await agent('POST', `/api/issues/${x}/move`, { status: 'review', afterKey: null })).body.resolvedAt, null)
})

test('ticket numbers are unique under parallel creation', async () => {
  const keys = (await Promise.all(Array.from({ length: 25 }, (_, i) => make(agent, `p${i}`)))).map((t) => t.key)
  assert.equal(new Set(keys).size, 25)
})

test('list pages do not skip or repeat; search works in Arabic', async () => {
  const seen: string[] = []
  let cursor: string | null = ''
  for (let i = 0; i < 40; i++) await make(agent, `Row ${i}`)
  do {
    const r: any = (await agent('GET', `/api/issues${cursor ? `?cursor=${cursor}` : ''}`)).body
    seen.push(...r.items.map((x: any) => x.key))
    cursor = r.next
  } while (cursor)
  assert.equal(seen.length, new Set(seen).size)
  assert.equal(seen.length, (await s.db.query(`SELECT count(*) AS n FROM issues`))[0].n)
  const t = await make(agent, 'الطابعة لا تعمل')
  assert.deepEqual((await agent('GET', `/api/issues?q=${encodeURIComponent('الطاب')}`)).body.items.map((i: any) => i.key), [t.key])
  assert.equal((await agent('GET', `/api/issues?q=${encodeURIComponent("' OR 1=1 -- & | !")}`)).status, 200)
})

test('attachments download as files, only for people who can see the ticket', async () => {
  const t = await make(sara, 'With file')
  const boundary = 'xx'
  const send = (size: number) => sara('POST', `/api/issues/${t.key}/attachments`,
    `--${boundary}\r\nContent-Disposition: form-data; name="f"; filename="../../<b>evil.html"\r\nContent-Type: text/html\r\n\r\n${'a'.repeat(size)}\r\n--${boundary}--\r\n`,
    { 'content-type': `multipart/form-data; boundary=${boundary}` })
  const f = (await send(20)).body
  const got = await sara('GET', `/api/attachments/${f.id}`)
  assert.equal(got.body, 'a'.repeat(20))
  assert.match(String(got.headers['content-disposition']), /^attachment/)
  assert.equal(got.headers['content-type'], 'application/octet-stream')
  assert.equal((await omar('GET', `/api/attachments/${f.id}`)).status, 404)
  assert.equal((await send(11 * 1024 * 1024)).status, 413)
  assert.equal((await sara('GET', `/api/issues/${t.key}`)).body.attachments.length, 1)
})

test('API tokens work for tickets but not for account or admin actions', async () => {
  const { token } = (await boss('POST', '/api/tokens', { name: 'script' })).body
  const h = { authorization: `Bearer ${token}` }
  const c = s.client()
  assert.equal((await c('GET', '/api/issues', undefined, h)).status, 200)
  assert.equal((await c('POST', '/api/users', { name: 'a', email: 'q@b.co', role: 'admin' }, h)).status, 403)
  assert.equal((await c('POST', '/api/tokens', { name: 'more' }, h)).status, 403)
})

test('switching someone off ends their session; the last admin is protected', async () => {
  const x = await s.join('Leaver', 'agent')
  assert.equal((await x('GET', '/api/issues')).status, 200)
  await s.admin('PATCH', `/api/users/${x.id}`, { active: false })
  assert.equal((await x('GET', '/api/issues')).status, 401)
  assert.equal((await s.admin('PATCH', `/api/users/${boss.id}`, { role: 'agent' })).status, 200)
  assert.equal((await s.admin('PATCH', `/api/users/${s.adminId}`, { role: 'agent' })).body.error, 'last_admin')
  await s.admin('PATCH', `/api/users/${boss.id}`, { role: 'admin' })
})

test('password links work once', async () => {
  const answer = (await s.admin('POST', `/api/users/${omar.id}/link`)).body
  assert.deepEqual(answer, { email: 'omar@example.com' }, 'the admin never sees the link')
  const token = await s.linkFor('omar@example.com')
  assert.equal((await s.client()('POST', '/api/reset', { token, password: 'short' })).status, 400)
  assert.equal((await s.client()('POST', '/api/reset', { token, password: PASSWORD })).status, 200)
  assert.equal((await s.client()('POST', '/api/reset', { token, password: PASSWORD })).body.error, 'link_expired')
})

test('guessing passwords locks the account, then slows the address', async () => {
  await s.join('Target', 'agent')
  const [a, b] = [s.client(), s.client()]
  for (let i = 0; i < 10; i++) assert.equal((await a('POST', '/api/login', { email: 'target@example.com', password: 'wrong' })).status, 401)
  for (let i = 0; i < 20; i++) await a('POST', '/api/login', { email: 'x@example.com', password: 'wrong' })
  assert.equal((await a('POST', '/api/login', { email: 'x@example.com', password: 'wrong' })).status, 429)
  assert.equal((await b('POST', '/api/login', { email: 'target@example.com', password: PASSWORD })).status, 401)
})

test('bad input gives 400, not a crash', async () => {
  for (const u of ['/api/issues?project=1', '/api/issues?cursor=abc', '/api/attachments/x', '/api/board?priority=zzz']) assert.equal((await agent('GET', u)).status, 400, u)
  assert.equal((await agent('POST', '/api/issues', { projectId: s.projectId, title: '' })).status, 400)
  assert.equal((await agent('POST', '/api/issues', { projectId: s.projectId, title: 'a\u0000b' })).status, 400)
})
