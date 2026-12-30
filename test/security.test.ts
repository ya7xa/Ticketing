// Attacks the system as each kind of person. Run it after every change: npm test
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { imageType } from '../server/files.ts'
import { PASSWORD, start } from './helpers.ts'

let s: Awaited<ReturnType<typeof start>>
type Who = Awaited<ReturnType<typeof s.join>>
let owner: Who, member: Who, outsider: Who, guest: Who, helper: Who
let secret = '', ticket: any, sprintId = '', fileId = '', hidden: any
const upload = (who: any, key: string, data: Buffer | string, name = 'a.txt', q = '') => {
  const head = Buffer.from(`--x\r\nContent-Disposition: form-data; name="f"; filename="${name}"\r\nContent-Type: text/html\r\n\r\n`)
  return who('POST', `/api/issues/${key}/attachments${q}`, Buffer.concat([head, Buffer.from(data as any), Buffer.from('\r\n--x--\r\n')]), { 'content-type': 'multipart/form-data; boundary=x' })
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

before(async () => {
  s = await start()
  secret = (await s.admin('POST', '/api/projects', { key: 'SEC', name: 'Secret merger', sprints: true })).body.id
  owner = await s.join('Owner', 'agent', s.admin, secret, 'owner')
  member = await s.join('Member', 'agent', s.admin, secret)
  outsider = await s.join('Outsider', 'agent') // in the help desk project only
  helper = await s.join('Helper', 'agent', s.admin, null) // in no project
  guest = await s.join('Guest', 'requester')
  ticket = (await member('POST', '/api/issues', { projectId: secret, title: 'Buy Falcon LLC', description: 'price 4M' })).body
  await member('POST', `/api/issues/${ticket.key}/comments`, { body: 'confidential' })
  fileId = (await upload(member, ticket.key, 'contract')).body.id
  sprintId = (await owner('POST', `/api/projects/${secret}/sprints`, { name: 'Sprint 1' })).body.id
  hidden = (await guest('POST', '/api/issues', { projectId: s.projectId, title: 'Guest ticket' })).body
})
after(() => s.stop())

test('someone outside a project learns nothing about it, by any route', async () => {
  for (const who of [outsider, helper, guest]) {
    const seen: string[] = []
    for (const u of ['/api/issues', '/api/issues?q=falcon', `/api/issues?project=${secret}`, `/api/board?project=${secret}`, '/api/board', `/api/projects/${secret}/backlog`, `/api/projects/${secret}/members`,
      '/api/stats', `/api/stats?project=${secret}`, '/api/overview', '/api/bootstrap', '/api/notifications', `/api/issues/${ticket.key}`, `/api/attachments/${fileId}`, `/api/attachments/${fileId}?view=1`, `/api/issues?sprint=${sprintId}`])
      seen.push(JSON.stringify((await who('GET', u)).body))
    assert.doesNotMatch(seen.join('\n'), /Falcon|SEC-|Secret merger|contract|confidential/)
    assert.equal((await who('GET', `/api/issues/${ticket.key}`)).status, 404)
    assert.equal((await who('GET', `/api/attachments/${fileId}`)).status, 404)
  }
})

test('someone outside a project cannot change anything in it', async () => {
  for (const who of [outsider, helper, guest]) for (const [m, u, b] of [
    ['PATCH', `/api/issues/${ticket.key}`, { version: 1, title: 'x' }], ['POST', `/api/issues/${ticket.key}/move`, { status: 'done', afterKey: null }],
    ['POST', `/api/issues/${ticket.key}/comments`, { body: 'x' }], ['DELETE', `/api/issues/${ticket.key}`], ['PUT', `/api/issues/${ticket.key}/people/${who.id}`],
    ['POST', '/api/issues', { projectId: secret, title: 'x' }], ['PATCH', `/api/projects/${secret}`, { portal: true }], ['PUT', `/api/projects/${secret}/members/${who.id}`, { role: 'owner' }],
    ['DELETE', `/api/projects/${secret}/members/${member.id}`], ['POST', `/api/projects/${secret}/sprints`, { name: 'x' }], ['POST', `/api/sprints/${sprintId}/start`], ['DELETE', `/api/sprints/${sprintId}`], ['DELETE', `/api/attachments/${fileId}`],
  ] as const) assert.equal((await who(m, u, b)).status, 404, `${m} ${u}`)
  assert.equal((await upload(outsider, ticket.key, 'x')).status, 404)
})

test('members work, owners manage: a member cannot take over a project', async () => {
  for (const [m, u, b] of [['PATCH', `/api/projects/${secret}`, { portal: true }], ['PUT', `/api/projects/${secret}/members/${member.id}`, { role: 'owner' }], ['PUT', `/api/projects/${secret}/members/${outsider.id}`, { role: 'member' }],
    ['DELETE', `/api/projects/${secret}/members/${owner.id}`], ['POST', `/api/projects/${secret}/sprints`, { name: 'x' }], ['POST', `/api/sprints/${sprintId}/start`], ['DELETE', `/api/issues/${ticket.key}`], ['GET', '/api/overview'],
    ['POST', '/api/projects', { key: 'MINE', name: 'x' }], ['POST', '/api/users', { name: 'x', email: 'x@example.com', role: 'admin' }], ['PATCH', '/api/settings', { name: 'x', domains: [], selfRegister: false, privateMail: false }]] as const)
    assert.equal((await member(m, u, b)).status, 403, `${m} ${u}`)
  assert.equal((await member('PATCH', '/api/me', { role: 'admin' })).status, 400)
})

test('adding someone to one ticket shows them that ticket and nothing else', async () => {
  const other = (await member('POST', '/api/issues', { projectId: secret, title: 'Second secret' })).body
  assert.equal((await member('PUT', `/api/issues/${ticket.key}/people/${helper.id}`)).status, 200)
  assert.equal((await helper('GET', `/api/issues/${ticket.key}`)).body.issue.title, 'Buy Falcon LLC')
  assert.deepEqual((await helper('GET', '/api/issues')).body.items.map((i: any) => i.key), [ticket.key])
  assert.equal((await helper('GET', `/api/issues/${other.key}`)).status, 404)
  assert.equal((await helper('GET', `/api/attachments/${fileId}`)).status, 200)
  assert.equal((await helper('PUT', `/api/issues/${ticket.key}/people/${outsider.id}`)).status, 403, 'they cannot pass it on')
  assert.equal((await member('PATCH', `/api/issues/${ticket.key}`, { version: (await member('GET', `/api/issues/${ticket.key}`)).body.issue.version, assigneeId: helper.id })).status, 200)
  await member('DELETE', `/api/issues/${ticket.key}/people/${helper.id}`)
  assert.equal((await helper('GET', `/api/issues/${ticket.key}`)).status, 404)
  assert.equal((await helper('GET', `/api/attachments/${fileId}`)).status, 404)
  assert.equal((await member('GET', `/api/issues/${ticket.key}`)).body.issue.assigneeId, null)
  assert.deepEqual((await helper('GET', '/api/notifications')).body.items, [], 'old notices go too')
})

test('work cannot be assigned to someone who cannot open the ticket', async () => {
  const v = (await member('GET', `/api/issues/${ticket.key}`)).body.issue.version
  for (const id of [outsider.id, guest.id]) assert.equal((await member('PATCH', `/api/issues/${ticket.key}`, { version: v, assigneeId: id })).body.error, 'bad_assignee')
})

test('leaving a project ends access at once and hands work back', async () => {
  const temp = await s.join('Temp', 'agent', s.admin, secret)
  const t = (await owner('POST', '/api/issues', { projectId: secret, title: 'Temp work', assigneeId: temp.id })).body
  assert.equal((await temp('GET', `/api/issues/${t.key}`)).status, 200)
  await owner('DELETE', `/api/projects/${secret}/members/${temp.id}`)
  assert.equal((await temp('GET', `/api/issues/${t.key}`)).status, 404)
  assert.equal((await owner('GET', `/api/issues/${t.key}`)).body.issue.assigneeId, null)
})

test('the database refuses hidden rows even to a query with no filter', async () => {
  const q = s.db.as({ orgId: s.orgId, id: outsider.id, role: 'agent' })
  assert.equal((await q.query(`SELECT 1 FROM issues WHERE project_id = $1`, [secret])).length, 0)
  for (const t of ['comments', 'activity', 'attachments']) assert.equal((await q.query(`SELECT 1 FROM ${t} WHERE issue_id = $1`, [ticket.id])).length, 0, t)
  for (const t of ['sprints', 'project_members']) assert.equal((await q.query(`SELECT 1 FROM ${t} WHERE project_id = $1`, [secret])).length, 0, t)
  assert.equal((await q.query(`UPDATE issues SET title = 'x' WHERE project_id = $1 RETURNING 1`, [secret])).length, 0)
  assert.equal((await q.query('SELECT 1 FROM audit_log')).length + (await q.query('SELECT 1 FROM webhooks')).length, 0)
  await assert.rejects(q.query('INSERT INTO project_members (project_id, user_id) VALUES ($1, $2)', [secret, outsider.id]), /row-level security/)
  await assert.rejects(q.query('INSERT INTO comments (issue_id, author_id, body) VALUES ($1, $2, $3)', [ticket.id, outsider.id, 'x']), /row-level security/)
  await assert.rejects(q.query('SELECT password_hash FROM users'), /permission denied/)
  await assert.rejects(s.db.as({ orgId: s.orgId, id: `${outsider.id}'; RESET ROLE; --`, role: 'admin' }).query('SELECT 1'), /Bad scope/)
})

test('a mention reaches people on the ticket only, and says who was missed', async () => {
  const c = (await member('POST', `/api/issues/${ticket.key}/comments`, { body: 'Hi @owner, and @outsider. Mail a@member.com @nobody' })).body
  assert.deepEqual([c.mentions, c.missed], [[owner.id], ['Outsider']])
  const n = (await owner('GET', '/api/notifications')).body
  assert.deepEqual([n.items[0].kind, n.items[0].key, n.items[0].actor], ['mentioned', ticket.key, 'Member'])
  assert.ok(!(await outsider('GET', '/api/notifications')).body.items.some((i: any) => i.key === ticket.key))
  const mail = (await s.inbox('owner@example.com'))[0]!
  assert.match(mail.text, /Member mentioned you/)
  assert.doesNotMatch(mail.subject + mail.text, /Falcon|Hi @owner/, 'private email never repeats the content')
  await owner('POST', '/api/notifications/read', {})
  assert.equal((await owner('GET', '/api/notifications')).body.unread, 0)
})

test('the person assigned gets an email', async () => {
  const t = (await owner('POST', '/api/issues', { projectId: secret, title: 'For you', assigneeId: member.id })).body
  assert.match((await s.inbox('member@example.com'))[0]!.text, new RegExp(`Owner assigned this ticket to you[^]*#issue-${t.key}`))
})

test('internal notes and their files stay hidden from requesters, even when mentioned', async () => {
  const f = (await upload(outsider, hidden.key, PNG, 'note.png', '?comment=1')).body
  assert.equal((await guest('GET', `/api/attachments/${f.id}`)).status, 404, 'not visible before posting')
  const c = (await outsider('POST', `/api/issues/${hidden.key}/comments`, { body: 'private @guest', internal: true, files: [f.id] })).body
  assert.deepEqual(c.mentions, [])
  const d = (await guest('GET', `/api/issues/${hidden.key}`)).body
  assert.deepEqual([d.comments, d.attachments, d.activity], [[], [], []])
  assert.equal((await guest('GET', `/api/attachments/${f.id}`)).status, 404)
  assert.ok(!(await s.inbox('guest@example.com')).some((m) => /mentioned|commented/.test(m.text)))
  assert.doesNotMatch(JSON.stringify(d.reach), /Outsider/, 'requesters are not shown the team')
})

test('nobody can post with, or delete, someone else’s upload', async () => {
  const f = (await upload(member, ticket.key, 'draft', 'd.txt', '?comment=1')).body
  assert.equal((await owner('POST', `/api/issues/${ticket.key}/comments`, { body: 'x', files: [f.id] })).status, 400)
  const mine = (await upload(owner, ticket.key, 'o')).body
  assert.equal((await member('DELETE', `/api/attachments/${mine.id}`)).status, 403)
  assert.equal((await member('POST', `/api/issues/${ticket.key}/comments`, { files: [f.id] })).body.missed.length, 0)
})

test('only real pictures are shown in the page; a disguised one is just a download', async () => {
  const good = (await upload(member, ticket.key, PNG, 'a.png')).body, bad = (await upload(member, ticket.key, '<svg onload=alert(1)>', 'b.png')).body
  assert.deepEqual([good.image, bad.image], [true, false])
  const g = await member('GET', `/api/attachments/${good.id}?view=1`), b = await member('GET', `/api/attachments/${bad.id}?view=1`)
  assert.equal(g.headers['content-type'], 'image/png')
  assert.equal(g.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual([b.headers['content-type'], String(b.headers['content-disposition']).slice(0, 10)], ['application/octet-stream', 'attachment'])
  assert.equal(imageType(Buffer.from('<html>')), null)
})

test('stored files are encrypted, and a changed or swapped one is rejected', async () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001', other = 'aaaaaaaa-0000-4000-8000-000000000002'
  const { readFile, writeFile } = await import('node:fs/promises')
  await s.files.put(id, Buffer.from('top secret'))
  const raw = await readFile(`data/test/uploads/${id}`)
  assert.ok(!raw.includes('top secret'))
  await writeFile(`data/test/uploads/${other}`, raw)
  await assert.rejects(s.files.get(other, 'disk'))
  raw[14]! ^= 1
  await writeFile(`data/test/uploads/${id}`, raw)
  await assert.rejects(s.files.get(id, 'disk'))
  for (const x of [id, other]) await s.files.remove(x, 'disk')
})

test('a password without the emailed code opens nothing', async () => {
  const c = s.client()
  const r = await c('POST', '/api/login', { email: 'member@example.com', password: PASSWORD })
  assert.equal(r.headers['set-cookie'], undefined)
  assert.equal((await c('GET', '/api/issues')).status, 401)
  const code = await s.codeFor('member@example.com'), wrong = code === '111111' ? '222222' : '111111', { challenge } = r.body
  // Ten guesses at the same moment still count as at most five.
  const tries = await Promise.all(Array.from({ length: 10 }, () => c('POST', '/api/login/code', { challenge, code: wrong })))
  assert.ok(tries.every((t) => t.status === 401))
  assert.equal((await c('POST', '/api/login/code', { challenge, code })).body.error, 'code_expired', 'the right code is dead after five wrong ones')
})

test('a code works once, in one browser, for one person, and only the newest', async () => {
  const c = s.client(), ask = async (email: string) => (await c('POST', '/api/login', { email, password: PASSWORD })).body.challenge
  const first = await ask('owner@example.com'), old = await s.codeFor('owner@example.com')
  const second = await ask('owner@example.com'), code = await s.codeFor('owner@example.com')
  assert.equal((await c('POST', '/api/login/code', { challenge: first, code: old })).status, 401, 'replaced by the newer one')
  const forOther = await ask('outsider@example.com')
  assert.equal((await c('POST', '/api/login/code', { challenge: forOther, code })).status, 401, 'belongs to someone else')
  const both = await Promise.all([0, 1].map(() => c('POST', '/api/login/code', { challenge: second, code })))
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 401], 'used twice at once, it works once')
  await s.db.query(`UPDATE login_codes SET expires_at = now() WHERE NOT used`)
  assert.equal((await c('POST', '/api/login/code', { challenge: forOther, code: await s.codeFor('outsider@example.com') })).status, 401, 'expired')
  let last = 0
  for (let i = 0; i < 6; i++) last = (await c('POST', '/api/login', { email: 'owner@example.com', password: PASSWORD })).status
  assert.equal(last, 429, 'codes cannot be requested without end')
})

test('sign-in and reset answers do not reveal who has an account', async () => {
  const c = s.client()
  const a = await c('POST', '/api/login', { email: 'member@example.com', password: 'wrong wrong' }), b = await c('POST', '/api/login', { email: 'nobody@example.com', password: 'wrong wrong' })
  assert.deepEqual([a.status, a.body], [b.status, b.body])
  assert.deepEqual((await c('POST', '/api/forgot', { email: 'nobody@example.com' })).body, (await c('POST', '/api/forgot', { email: 'member@example.com' })).body)
})

test('registration is off by default, limited to the organisation’s domain, and needs a working inbox', async () => {
  const c = s.client()
  assert.equal((await c('POST', '/api/register', { name: 'New', email: 'new@corp.om' })).status, 403)
  const set = (d: object) => s.admin('PATCH', '/api/settings', { name: 'Acme', domains: ['corp.om'], selfRegister: true, privateMail: true, ...d })
  assert.equal((await set({ domains: ['gmail.com'] })).body.error, 'public_domain')
  assert.equal((await set({ domains: [] })).body.error, 'public_domain')
  assert.equal((await set({})).status, 200)
  assert.equal((await c('POST', '/api/register', { name: 'New', email: 'new@evil.om' })).body.error, 'bad_domain')
  assert.equal((await c('POST', '/api/register', { name: 'New', email: 'new@corp.om' })).status, 200)
  assert.equal((await s.login('new@corp.om')).result.status, 401, 'no way in before the link')
  const n = await s.follow('new@corp.om')
  const boot = (await n('GET', '/api/bootstrap')).body
  assert.equal(boot.user.role, 'agent')
  assert.ok(!boot.projects.some((p: any) => p.role), 'a new person belongs to no project')
  assert.equal((await s.admin('POST', '/api/users', { name: 'X', email: 'x@other.om', role: 'agent' })).body.error, 'bad_domain')
  assert.equal((await s.admin('POST', '/api/users', { name: 'Client', email: 'client@other.om', role: 'requester' })).status, 200)
  await s.admin('PATCH', '/api/settings', { name: 'Acme', domains: [], selfRegister: false, privateMail: true })
})

test('deleting a person ends access and removes their name and email', async () => {
  const x = await s.join('Leaver', 'agent', s.admin, secret)
  const t = (await owner('POST', '/api/issues', { projectId: secret, title: 'Handover', assigneeId: x.id })).body
  await x('POST', `/api/issues/${t.key}/comments`, { body: 'bye' })
  const { token } = (await x('POST', '/api/tokens', { name: 't' })).body
  assert.equal((await s.admin('DELETE', `/api/users/${s.adminId}`)).body.error, 'not_yourself')
  assert.equal((await s.admin('DELETE', `/api/users/${x.id}`)).status, 200)
  assert.equal((await x('GET', '/api/issues')).status, 401)
  assert.equal((await s.client()('GET', '/api/issues', undefined, { authorization: `Bearer ${token}` })).status, 401)
  assert.equal((await s.login('leaver@example.com')).result.status, 401)
  const d = (await owner('GET', `/api/issues/${t.key}`)).body
  assert.deepEqual([d.issue.assigneeId, d.comments.length, d.people.find((p: any) => p.id === x.id)?.deleted], [null, 1, true])
  assert.equal((await s.db.query(`SELECT 1 FROM users WHERE name = 'Leaver' OR email = 'leaver@example.com'`)).length, 0)
  assert.equal((await s.admin('POST', '/api/users', { name: 'Again', email: 'leaver@example.com', role: 'agent' })).status, 200)
})

test('sprints: one at a time, and unfinished work goes where the owner says', async () => {
  const next = (await owner('POST', `/api/projects/${secret}/sprints`, { name: 'Sprint 2' })).body
  const make = async (title: string, status: string) => (await member('POST', '/api/issues', { projectId: secret, title, status, sprintId })).body
  const done = await make('A', 'done'), open = await make('B', 'progress')
  assert.equal((await owner('POST', `/api/sprints/${sprintId}/start`)).status, 200)
  assert.equal((await owner('POST', `/api/sprints/${next.id}/start`)).body.error, 'sprint_running')
  assert.equal((await member('GET', `/api/board?project=${secret}&sprint=active`)).body.progress.total, 1)
  assert.equal((await owner('GET', '/api/overview')).body.projects[0].sprint.total, 2)
  await owner('POST', `/api/sprints/${sprintId}/complete`, { moveTo: next.id })
  const where = async (k: string) => (await member('GET', `/api/issues/${k}`)).body.issue.sprintId
  assert.deepEqual([await where(done.key), await where(open.key)], [sprintId, next.id])
  assert.equal((await member('POST', '/api/issues', { projectId: s.projectId, title: 'x', sprintId: next.id })).body.sprintId, null, 'planning fields are ignored from outside the team')
})

test('odd input is refused, not crashed on or stored', async () => {
  const bad = ["'; DROP TABLE users; --", '../../etc/passwd', '%00', '{"$gt":""}', 'a'.repeat(5000)]
  for (const b of bad) {
    for (const u of ['/api/issues/', '/api/attachments/', '/api/projects/']) {
      const r = await member('GET', u + encodeURIComponent(b) + (u.includes('projects') ? '/backlog' : ''))
      assert.ok(r.status >= 400 && r.status < 500, `${u}${b.slice(0, 20)} ${r.status}`)
    }
    assert.ok([200, 400].includes((await member('GET', `/api/issues?q=${encodeURIComponent(b.slice(0, 150))}`)).status))
  }
  for (const body of [{ title: { a: 1 } }, { title: 'x', extra: 1 }, { title: 'x', __proto__: { role: 'admin' }, reporterId: owner.id }, { title: 'x', checklist: [{ id: 'a', text: 'x', done: 'yes' }] }])
    assert.equal((await member('POST', '/api/issues', { projectId: secret, ...body })).status, 400)
  assert.equal((await member('POST', '/api/issues', Buffer.from('{bad json'), { 'content-type': 'application/json' })).status, 400)
  assert.equal((await member('POST', `/api/issues/${ticket.key}/comments`, { body: 'x'.repeat(300_000) })).status, 413)
})

test('every page carries the protective headers', async () => {
  const h = (await s.client()('GET', '/api/bootstrap')).headers
  assert.match(String(h['content-security-policy']), /default-src 'self';script-src 'self';.*frame-ancestors 'none'/)
  assert.equal(h['x-content-type-options'], 'nosniff')
  assert.equal(h['cache-control'], 'no-store')
})
