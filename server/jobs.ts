import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import nodemailer from 'nodemailer'
import type { FastifyBaseLogger } from 'fastify'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import type { Files } from './files.ts'
import { sign } from './security.ts'

export interface Mail { to: string; subject: string; text: string; messageId?: string; references?: string }

/** Work that leaves the building goes through this table, so a mail server outage never loses a message or slows a click. */
export async function enqueue(q: Queryable, kind: 'mail' | 'webhook', payload: object) {
  await q.query('INSERT INTO jobs (kind, payload) VALUES ($1, $2::jsonb)', [kind, JSON.stringify(payload)])
}

const MAX_ATTEMPTS = 8

export function startWorker(db: Db, c: Config, log: FastifyBaseLogger, files: Files) {
  const mailer = c.SMTP_HOST
    ? nodemailer.createTransport({
        host: c.SMTP_HOST, port: c.SMTP_PORT, secure: c.SMTP_SECURE, requireTLS: !c.SMTP_SECURE && c.SMTP_REQUIRE_TLS,
        ignoreTLS: !c.SMTP_SECURE && !c.SMTP_REQUIRE_TLS,
        auth: c.SMTP_USER ? { user: c.SMTP_USER, pass: c.SMTP_PASS } : undefined,
        pool: true, connectionTimeout: 10_000, socketTimeout: 30_000,
      })
    : null

  async function run(job: { kind: string; payload: any }) {
    if (job.kind === 'mail') {
      const m = job.payload as Mail
      if (!mailer) return void console.log(`\n--- email to ${m.to} (SMTP_HOST is not set, so it is shown here)\n${m.subject}\n\n${m.text}---\n`)
      await mailer.sendMail({
        from: { name: c.APP_NAME, address: c.MAIL_FROM }, to: m.to, subject: m.subject, text: m.text,
        messageId: m.messageId, references: m.references, headers: { 'Auto-Submitted': 'auto-generated' },
      })
    } else {
      const [hook] = await db.query('SELECT url, secret FROM webhooks WHERE id = $1 AND active', [job.payload.webhookId])
      if (!hook) return
      const body = JSON.stringify(job.payload.event)
      try {
        await post(hook.url, body, { 'x-signature-256': 'sha256=' + sign(hook.secret, body) }, c.WEBHOOK_ALLOW_PRIVATE)
        await db.query('UPDATE webhooks SET last_error = NULL WHERE id = $1 AND last_error IS NOT NULL', [job.payload.webhookId])
      } catch (e) {
        await db.query('UPDATE webhooks SET last_error = $2 WHERE id = $1', [job.payload.webhookId, String((e as Error).message).slice(0, 300)])
        throw e
      }
    }
  }

  let stopped = false, timer: NodeJS.Timeout, active: Promise<void> = Promise.resolve()
  async function tick() {
    try {
      for (;;) {
        // Claiming moves run_at forward: if this process dies, the job is retried after two minutes.
        const jobs = await db.query(
          `UPDATE jobs SET attempts = attempts + 1, run_at = now() + interval '2 minutes'
           WHERE id IN (SELECT id FROM jobs WHERE NOT failed AND run_at <= now() ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED)
           RETURNING id, kind, payload, attempts`)
        await Promise.all(jobs.map(async (job) => {
          try {
            await run(job)
            await db.query('DELETE FROM jobs WHERE id = $1', [job.id])
          } catch (e) {
            const msg = String((e as Error).message).slice(0, 300)
            log.warn({ job: job.id, kind: job.kind, attempt: job.attempts, err: msg }, 'job failed')
            await db.query(
              `UPDATE jobs SET last_error = $2, failed = $3, run_at = now() + make_interval(secs => $4) WHERE id = $1`,
              [job.id, msg, job.attempts >= MAX_ATTEMPTS, Math.min(3600, 5 * 2 ** job.attempts)])
          }
        }))
        if (jobs.length < 10 || stopped) break
      }
    } catch (e) {
      log.error(e, 'worker')
    }
    if (!stopped) timer = setTimeout(() => (active = tick()), 2000)
  }
  timer = setTimeout(() => (active = tick()), 100)

  const cleanup = setInterval(() => {
    Promise.all([
      db.query('DELETE FROM sessions WHERE expires_at < now()'),
      db.query(`DELETE FROM login_codes WHERE created_at < now() - interval '1 day'`),
      db.query(`DELETE FROM notifications WHERE created_at < now() - interval '180 days'`),
      db.query(`DELETE FROM users WHERE self_registered AND pending AND created_at < now() - interval '7 days'`), // never confirmed their email
      db.query(`DELETE FROM attachments WHERE pending AND created_at < now() - interval '1 day' RETURNING id, store`).then((l) => Promise.all(l.map((f) => files.remove(f.id, f.store)))),
      db.query('DELETE FROM password_links WHERE expires_at < now()'),
      db.query(`DELETE FROM inbound_seen WHERE seen_at < now() - interval '90 days'`),
      db.query('DELETE FROM audit_log WHERE created_at < now() - make_interval(days => $1)', [c.LOG_DAYS]),
      db.query(`DELETE FROM jobs WHERE failed AND run_at < now() - interval '14 days'`),
    ]).catch((e) => log.error(e, 'cleanup'))
  }, 3600_000)

  return async () => { stopped = true; clearTimeout(timer); clearInterval(cleanup); await active; mailer?.close() }
}

const priv = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) priv.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) priv.addSubnet(net, bits, 'ipv6')
export const isPrivate = (ip: string) => priv.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4') // also covers ::ffff:a.b.c.d

/** Refuses addresses inside your network at connection time, so a webhook cannot be used to reach internal servers. */
function post(target: string, body: string, headers: Record<string, string>, allowPrivate: boolean) {
  const url = new URL(target)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  return new Promise<void>((ok, fail) => {
    if (!allowPrivate && isIP(host) && isPrivate(host)) return fail(new Error('Address is inside a private network'))
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST', timeout: 10_000,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers },
      lookup: (h, opts, cb) => lookup(h, { ...opts, all: true }, (err, list) => {
        if (err) return cb(err, '', 0)
        const good = allowPrivate ? list : list.filter((a) => !isPrivate(a.address))
        if (!good.length) return cb(new Error('Address is inside a private network'), '', 0)
        if ((opts as any).all) (cb as any)(null, good)
        else cb(null, good[0]!.address, good[0]!.family)
      }),
    }, (res) => {
      res.resume()
      const s = res.statusCode ?? 0
      if (s >= 200 && s < 300) ok()
      else fail(new Error(`Receiver answered ${s}`))
    })
    req.on('timeout', () => req.destroy(new Error('Timed out')))
    req.on('error', fail)
    req.end(body)
  })
}
