import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { simpleParser, type ParsedMail } from 'mailparser'
import { SMTPServer } from 'smtp-server'
import { handleMail, newText } from '../server/inbound.ts'
import { isPrivate, startWorker } from '../server/jobs.ts'
import { sign } from '../server/security.ts'
import { start } from './helpers.ts'

const inbox: ParsedMail[] = []
const smtp = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], onData: (st, _s, cb) => { simpleParser(st).then((m) => { inbox.push(m); cb() }, cb) } })
const hooks: { body: string; sig: string }[] = []
const receiver = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { hooks.push({ body: b, sig: String(req.headers['x-signature-256']) }); res.end() }) })

let s: Awaited<ReturnType<typeof start>>, sara: Awaited<ReturnType<typeof s.join>>, stopWorker: () => Promise<void>
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 100)); assert.ok(f(), 'timed out') }

before(async () => {
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r))
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
  s = await start({ COMPANIES: 'many', SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.server.address() as AddressInfo).port), SMTP_REQUIRE_TLS: 'false', MAIL_SECRET: 'm'.repeat(32), WEBHOOK_ALLOW_PRIVATE: 'true' })
  sara = await s.join('Sara', 'requester')
  await s.db.query('UPDATE orgs SET private_mail = false')
  stopWorker = startWorker(s.db, s.c, s.app.log, s.files)
})
after(async () => { await stopWorker(); await s.stop(); smtp.close(() => {}); receiver.close() })

const mail = (o: { from: string; subject: string; text: string; ref?: string; id: string; extra?: string }) =>
  simpleParser(`From: ${o.from}\r\nTo: support@example.com\r\nSubject: ${o.subject}\r\nMessage-ID: <${o.id}@x>\r\n${o.ref ? `In-Reply-To: ${o.ref}\r\n` : ''}${o.extra ?? ''}\r\n${o.text}\r\n`)

test('a comment reaches the requester by email, and the emailed reply becomes a comment', async () => {
  const t = (await sara('POST', '/api/issues', { projectId: s.projectId, title: 'No sound' })).body
  await s.admin('POST', `/api/issues/${t.key}/comments`, { body: 'INTERNAL', internal: true })
  await s.admin('POST', `/api/issues/${t.key}/comments`, { body: 'Which headset?' })
  await until(() => inbox.some((m) => m.text?.includes('Which headset?')))
  assert.ok(!inbox.some((m) => m.text?.includes('INTERNAL')))
  const ref = inbox.find((m) => m.text?.includes('Which headset?'))!.messageId!

  const reply = { subject: 'Re: No sound', text: 'The blue one\r\n\r\nOn Mon, someone wrote:\r\n> Which headset?', ref }
  assert.equal(await handleMail(s.db, s.c, s.issues, await mail({ ...reply, from: 'sara@example.com', id: 'r1' })), 'comment')
  assert.equal(await handleMail(s.db, s.c, s.issues, await mail({ ...reply, from: 'sara@example.com', id: 'r1' })), 'duplicate')
  const d = (await sara('GET', `/api/issues/${t.key}`)).body
  assert.deepEqual(d.comments.map((c: any) => [c.body, c.source]), [['Which headset?', 'web'], ['The blue one', 'email']])

  // A real reference from the wrong sender, and a made-up reference, never add to the ticket.
  assert.equal(await handleMail(s.db, s.c, s.issues, await mail({ ...reply, from: 'stranger@example.org', id: 'r2' })), 'unknown sender')
  const fake = ref.replace(/\.[0-9a-f]{32}@/, `.${'0'.repeat(32)}@`)
  assert.equal(await handleMail(s.db, s.c, s.issues, await mail({ ...reply, ref: fake, from: 'sara@example.com', id: 'r3' })), 'ticket')
  assert.equal((await sara('GET', `/api/issues/${t.key}`)).body.comments.length, 2)
})

test('strangers can write to a company address only when that is allowed', async () => {
  const c = { ...s.c, IMAP_ACCEPT_UNKNOWN: true }
  const to = (addr: string, from: string, id: string) => simpleParser(`From: ${from}\r\nTo: ${addr}\r\nSubject: Hello\r\nMessage-ID: <${id}@x>\r\n\r\nHi\r\n`).then((m) => handleMail(s.db, c, s.issues, m))
  assert.equal(await to('support@example.com', 'new1@example.org', 's1'), 'no company in the address')
  assert.equal(await to('support+nobody@example.com', 'new2@example.org', 's2'), 'no company in the address')
  assert.equal(await to('support+acme@example.com', 'new3@example.org', 's3'), 'ticket')
  await s.admin('POST', '/api/companies', { company: 'Other', slug: 'other', projectKey: 'HD', projectName: 'P', adminName: 'O', adminEmail: 'o@example.com' })
  assert.equal(await to('support+other@example.com', 'sara@example.com', 's4'), 'sender belongs to another company')
})

test('automatic replies are ignored, so mail cannot loop', async () => {
  assert.equal(await handleMail(s.db, s.c, s.issues, await mail({ from: 'sara@example.com', subject: 'Out of office', text: 'Away', id: 'a1', extra: 'Auto-Submitted: auto-replied\r\n' })), 'ignored')
})

test('webhooks are signed', async () => {
  const { secret } = (await s.admin('POST', '/api/webhooks', { url: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/` })).body
  await s.admin('POST', '/api/issues', { projectId: s.projectId, title: 'Hook me' })
  await until(() => hooks.length > 0)
  assert.equal(JSON.parse(hooks[0]!.body).type, 'issue.created')
  assert.equal(hooks[0]!.sig, 'sha256=' + sign(secret, hooks[0]!.body))
})

test('forgotten password: same answer for everyone, email only for real accounts', async () => {
  const before = inbox.length
  assert.deepEqual((await s.client()('POST', '/api/forgot', { email: 'nobody@example.com' })).body, { ok: true })
  assert.deepEqual((await s.client()('POST', '/api/forgot', { email: 'sara@example.com' })).body, { ok: true })
  await until(() => inbox.slice(before).some((m) => m.text?.includes('#reset-')))
  assert.equal((await s.db.query('SELECT count(*) AS n FROM jobs'))[0].n, 0, 'sent links are not kept')
})

test('private addresses are recognised, quoted text is cut', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) assert.ok(isPrivate(ip), ip)
  for (const ip of ['8.8.8.8', '2606:4700::1111']) assert.ok(!isPrivate(ip), ip)
  assert.equal(newText('Hi\n> old'), 'Hi')
})
