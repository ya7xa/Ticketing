import type { FastifyBaseLogger } from 'fastify'
import { ImapFlow } from 'imapflow'
import { simpleParser, type ParsedMail } from 'mailparser'
import { newHandle } from './accounts.ts'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import type { Issues } from './issues.ts'
import { readMessageIds, type Actor } from './notify.ts'

const MAX_BYTES = 10 * 1024 * 1024

/** Drops the quoted history under a reply. */
export function newText(text: string) {
  const lines = text.replace(/\r/g, '').split('\n')
  const cut = lines.findIndex((l) => /^\s*>/.test(l) || /^-{2,}\s*(Original Message|الرسالة الأصلية)/i.test(l) || /^(On .{5,200} wrote:|في .{5,200} كتب.*:)\s*$/.test(l) || /^_{10,}$/.test(l))
  return (cut >= 0 ? lines.slice(0, cut) : lines).join('\n').trim()
}

/** Turns one email into a comment (a genuine reply) or a new ticket. Returns what it did. */
export async function handleMail(db: Db, c: Config, issues: Issues, mail: ParsedMail): Promise<string> {
  const from = mail.from?.value[0]?.address?.toLowerCase()
  const id = mail.messageId ?? `${from}-${mail.date?.toISOString()}-${mail.subject}`
  if ((await db.query('SELECT 1 FROM inbound_seen WHERE message_id = $1', [id])).length) return 'duplicate'
  const done = async (result: string) => {
    await db.query('INSERT INTO inbound_seen (message_id) VALUES ($1) ON CONFLICT DO NOTHING', [id])
    return result
  }
  const auto = String(mail.headers.get('auto-submitted') ?? 'no')
  if (!from || from === c.MAIL_FROM.toLowerCase() || !auto.startsWith('no') || /^(bulk|junk|list)$/i.test(String(mail.headers.get('precedence') ?? ''))) return done('ignored')

  let [user] = await db.query<Actor & { active: boolean }>(
    `SELECT u.id, u.name, u.email, u.role, u.lang, u.org_id AS "orgId", u.active AND o.active AS active
     FROM users u JOIN orgs o ON o.id = u.org_id WHERE lower(u.email) = $1`, [from])
  if (user && !user.active) return done('ignored')
  // support+acme@example.com is the address of the company with the short name "acme".
  const [box, domain] = c.MAIL_FROM.toLowerCase().split('@')
  const to = [mail.to, mail.cc].flat().flatMap((a) => a?.value ?? []).map((a) => a.address?.toLowerCase() ?? '')
  const slug = to.find((a) => a.startsWith(`${box}+`) && a.endsWith(`@${domain}`))?.slice(box!.length + 1, -domain!.length - 1)
  const [org] = slug ? await db.query('SELECT id FROM orgs WHERE slug = $1 AND active', [slug]) : []
  const text = newText(mail.text ?? '').slice(0, 20_000)

  // A comment needs both our signed Message-ID and the matching sender. A "From" address alone is easy to forge.
  const refs = [mail.inReplyTo, ...(Array.isArray(mail.references) ? mail.references : [mail.references])].filter(Boolean).join(' ')
  const ref = readMessageIds(c, refs)
  if (ref && user && ref.userId === user.id && text) {
    await issues.comment(user, ref.key, { body: text, internal: false, files: [] }, 'email')
    return done('comment')
  }

  if (!user) {
    if (!c.IMAP_ACCEPT_UNKNOWN) return done('unknown sender')
    if (!org) return done('no company in the address')
    ;[user] = await db.query(`INSERT INTO users (name, email, role, org_id, handle) VALUES ($1, $2, 'requester', $3, $4) RETURNING id, name, email, role, lang, org_id AS "orgId", active`,
      [(mail.from!.value[0]!.name || from).slice(0, 100), from, org.id, await newHandle(db, org.id, from)])
  }
  if (slug && org?.id !== user!.orgId) return done('sender belongs to another company')
  const [project] = await db.as(user!).query('SELECT id FROM projects WHERE portal ORDER BY created_at LIMIT 1')
  if (!project) return 'no project' // left unread, so it is picked up once a project is open to requesters
  // A forged sender can open a ticket but never acts with staff rights.
  await issues.create({ ...user!, role: 'requester' }, {
    projectId: project.id, title: (mail.subject?.trim() || text.split('\n')[0] || from).slice(0, 200), description: text,
    type: 'request', priority: 'medium', status: 'todo', assigneeId: null, labels: [], dueDate: null, sprintId: null, points: null, checklist: [],
  })
  return done('ticket')
}

export function startInbound(db: Db, c: Config, issues: Issues, log: FastifyBaseLogger) {
  let stopped = false, timer: NodeJS.Timeout
  async function poll() {
    const client = new ImapFlow({
      host: c.IMAP_HOST!, port: c.IMAP_PORT, secure: c.IMAP_SECURE, doSTARTTLS: c.IMAP_SECURE ? undefined : true,
      auth: { user: c.IMAP_USER ?? '', pass: c.IMAP_PASS ?? '' }, logger: false, socketTimeout: 60_000,
    })
    client.on('error', (e: Error) => log.warn({ err: e.message }, 'imap'))
    try {
      await client.connect()
      const lock = await client.getMailboxLock('INBOX')
      try {
        const uids = (await client.search({ seen: false }, { uid: true })) || []
        for (const uid of uids.slice(0, 50)) {
          try {
            const msg = await client.fetchOne(String(uid), { source: { maxLength: MAX_BYTES } }, { uid: true })
            if (!msg || !msg.source) continue
            const result = await handleMail(db, c, issues, await simpleParser(msg.source, { skipHtmlToText: false }))
            log.info({ uid, result }, 'inbound mail')
            if (result !== 'no project') await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
          } catch (e) {
            log.error({ uid, err: (e as Error).message }, 'inbound mail failed')
          }
        }
      } finally {
        lock.release()
      }
      await client.logout()
    } catch (e) {
      log.warn({ err: (e as Error).message }, 'imap poll failed')
      client.close()
    }
    if (!stopped) timer = setTimeout(poll, c.IMAP_POLL_SECONDS * 1000)
  }
  timer = setTimeout(poll, 1000)
  return () => { stopped = true; clearTimeout(timer) }
}
