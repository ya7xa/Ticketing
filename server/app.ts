import { createReadStream, createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import serveStatic from '@fastify/static'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { z } from 'zod'
import { LOG_GROUPS, ROLES, type Bootstrap, type LogEntry } from '../shared/constants.ts'
import { SAMPLE_ISSUES } from '../shared/sample.ts'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import { HttpError, forbidden, notFound } from './errors.ts'
import { Issues, commentSchema, createSchema, filterSchema, moveSchema, patchSchema } from './issues.ts'
import { enqueue } from './jobs.ts'
import { mailLink, type Actor } from './notify.ts'
import { checkPassword, hashPassword, hashToken, newToken, safeEqual } from './security.ts'

declare module 'fastify' {
  interface FastifyRequest { actor: Person | null; viaToken: boolean }
}

/** A signed-in person. Platform admins have no company until they open one. */
type Person = Omit<Actor, 'orgId'> & { orgId: string | null; orgName: string | null; platform: boolean }

const PERSON = `u.id, u.name, u.email, u.lang, u.role = 'platform' AS platform, CASE u.role WHEN 'platform' THEN 'admin' ELSE u.role END AS role, o.id AS "orgId", o.name AS "orgName"`
const SESSION_DAYS = 7
const name = z.string().trim().min(1).max(100)
const email = z.string().trim().toLowerCase().max(254).pipe(z.email())
const password = z.string().min(12).max(128)
const lang = z.enum(['en', 'ar'])
const projectKey = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,9}$/)
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,29}$/)
const idParam = z.object({ id: z.uuid() })
const keyParam = z.object({ key: z.string().max(30) })

export async function buildApp(db: Db, c: Config) {
  const https = c.PUBLIC_URL.startsWith('https:')
  const cookieName = https ? '__Host-session' : 'session'
  const uploads = resolve(c.DATA_DIR === 'memory://' ? './data/test' : c.DATA_DIR, 'uploads')
  mkdirSync(uploads, { recursive: true })
  const issues = new Issues(db, c)
  const app = Fastify({
    logger: { level: c.LOG_LEVEL, redact: ['req.headers.cookie', 'req.headers.authorization'] },
    trustProxy: c.TRUST_PROXY, bodyLimit: 256 * 1024,
  })

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"],
        connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    hsts: https ? { maxAge: 31536000 } : false,
  })
  await app.register(cookie)
  await app.register(rateLimit, { global: true, max: c.RATE_LIMIT, timeWindow: '1 minute', errorResponseBuilder: () => new HttpError(429, 'slow_down') })
  await app.register(multipart, { limits: { fileSize: c.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 0 } })
  const strict = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } })

  app.setErrorHandler((e: any, req, reply) => {
    let status = 500, code = 'server_error'
    if (e instanceof HttpError) ({ status, code } = e)
    else if (e instanceof z.ZodError) return reply.status(400).send({ error: 'invalid', field: String(e.issues[0]?.path[0] ?? '') })
    else if (e.code === '23505') [status, code] = [409, 'exists']
    else if (e.code === '22P02' || e.code === '22021') [status, code] = [400, 'invalid']
    else if (e.code === 'FST_REQ_FILE_TOO_LARGE') [status, code] = [413, 'too_large']
    else if (e.statusCode && e.statusCode < 500) [status, code] = [e.statusCode, 'invalid']
    if (status >= 500) req.log.error(e)
    return reply.status(status).send({ error: code })
  })

  // ---- who is asking -------------------------------------------------------
  app.decorateRequest('actor', null)
  app.decorateRequest('viaToken', false)
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return
    reply.header('cache-control', 'no-store')
    const bearer = req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
    if (bearer) {
      const [u] = await db.query(
        `UPDATE api_tokens t SET last_used_at = now() FROM users u JOIN orgs o ON o.id = u.org_id AND o.active
         WHERE t.token_hash = $1 AND u.id = t.user_id AND u.active RETURNING ${PERSON}`, [hashToken(bearer)])
      if (!u) throw new HttpError(401, 'signed_out')
      req.actor = u
      req.viaToken = true
      return
    }
    // Another website cannot add this header without a CORS permission this server never gives.
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'app') throw forbidden()
    const token = req.cookies[cookieName]
    if (!token) return
    const [u] = await db.query(
      `SELECT ${PERSON} FROM sessions s JOIN users u ON u.id = s.user_id
         LEFT JOIN orgs o ON o.id = CASE WHEN u.role = 'platform' THEN s.acting_org ELSE u.org_id END
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active AND (u.role = 'platform' OR o.active)`, [hashToken(token)])
    req.actor = u ?? null
  })

  const signedIn = (req: FastifyRequest) => { if (!req.actor) throw new HttpError(401, 'signed_out'); return req.actor }
  /** Someone working in a company. */
  const user = (req: FastifyRequest): Actor => { const u = signedIn(req); if (!u.orgId) throw forbidden(); return u as Actor }
  /** Account and admin actions need a person signed in; an API token is not enough. */
  const person = (req: FastifyRequest) => { const u = signedIn(req); if (req.viaToken) throw forbidden(); return u }
  const admin = (req: FastifyRequest) => { const u = user(req); if (req.viaToken || u.role !== 'admin') throw forbidden(); return u }
  const platform = (req: FastifyRequest) => { const u = person(req); if (!u.platform) throw forbidden(); return u }
  /** One line in the log. It belongs to the company it happened in, or to the platform when there is none. */
  const audit = (q: Queryable, req: FastifyRequest, action: string, target?: string | null, who: { id?: string | null; orgId?: string | null } = req.actor ?? {}) =>
    q.query('INSERT INTO audit_log (org_id, actor_id, action, target, ip) VALUES ($1, $2, $3, $4, $5)', [who.orgId ?? null, who.id ?? null, action, target ?? null, req.ip])

  async function signIn(reply: FastifyReply, userId: string, actingOrg: string | null = null) {
    const token = newToken()
    await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at, acting_org) VALUES ($1, $2, now() + make_interval(days => $3), $4)`, [hashToken(token), userId, SESSION_DAYS, actingOrg])
    reply.setCookie(cookieName, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: https, maxAge: SESSION_DAYS * 86400 })
  }
  async function passwordLink(q: Queryable, userId: string, hours: number) {
    const token = newToken()
    await q.query('DELETE FROM password_links WHERE user_id = $1', [userId])
    await q.query('INSERT INTO password_links (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))', [hashToken(token), userId, hours])
    return `${c.PUBLIC_URL.replace(/\/$/, '')}/#reset-${token}`
  }

  // ---- start-up and accounts -----------------------------------------------
  const needsSetup = async (q: Queryable) => !(await q.query('SELECT 1 FROM users LIMIT 1')).length

  app.get('/api/bootstrap', async (req): Promise<Bootstrap> => {
    const a = req.actor
    const base = {
      appName: c.APP_NAME, needsSetup: !a && (await needsSetup(db)), needsSetupToken: !!c.SETUP_TOKEN,
      features: { mail: !!c.SMTP_HOST, inbound: !!c.IMAP_HOST, attachments: true, integrations: true },
      org: a?.orgId ? { id: a.orgId, name: a.orgName! } : null, platform: !!a?.platform,
    }
    if (!a) return { ...base, user: null, users: [], projects: [] }
    if (!a.orgId) return { ...base, user: { ...a, active: true }, users: [], projects: [] }
    const staff = a.role !== 'requester', company = db.org(a.orgId)
    const [users, projects] = await Promise.all([
      staff
        ? company.query('SELECT id, name, email, role, active, password_hash IS NULL AS pending FROM users ORDER BY name')
        : company.query(`SELECT id, name, role, active FROM users WHERE role <> 'requester' OR id = $1 ORDER BY name`, [a.id]),
      company.query(`SELECT id, key, name, description, portal FROM projects ${staff ? '' : 'WHERE portal'} ORDER BY created_at`),
    ])
    return { ...base, user: { ...a, active: true }, users, projects }
  })

  const companyFields = { company: name, slug, projectKey, projectName: name, lang: lang.default('en') }
  async function createCompany(q: Queryable, d: { company: string; slug: string; projectKey: string; projectName: string }) {
    const [org] = await q.query('INSERT INTO orgs (name, slug) VALUES ($1, $2) RETURNING id', [d.company, d.slug])
    const [p] = await q.query('INSERT INTO projects (org_id, key, name, portal) VALUES ($1, $2, $3, true) RETURNING id', [org.id, d.projectKey, d.projectName])
    return { orgId: org.id as string, projectId: p.id as string }
  }

  app.post('/api/setup', strict(10), async (req, reply) => {
    const d = z.object({ name, email, password, ...companyFields, sample: z.boolean().default(false), setupToken: z.string().max(200).default('') }).parse(req.body)
    if (c.SETUP_TOKEN && !safeEqual(d.setupToken, c.SETUP_TOKEN)) throw new HttpError(403, 'bad_setup_token')
    const hash = await hashPassword(d.password)
    const { actor, projectId } = await db.tx(async (q) => {
      await q.query('LOCK TABLE users IN EXCLUSIVE MODE')
      if (!(await needsSetup(q))) throw forbidden()
      const [u] = await q.query(`INSERT INTO users (name, email, password_hash, role, lang) VALUES ($1, $2, $3, 'platform', $4) RETURNING id, name, email, lang`, [d.name, d.email, hash, d.lang])
      const { orgId, projectId } = await createCompany(q, d)
      await audit(q, req, 'setup', d.company, { id: u.id })
      return { actor: { ...u, role: 'admin', platform: true, orgId } as Actor, projectId }
    })
    if (d.sample) {
      const day = (n: number | null) => (n === null ? null : new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10))
      for (const { due, ...s } of [...SAMPLE_ISSUES].reverse()) await issues.create(actor, { ...s, projectId, dueDate: day(due), assigneeId: null })
    }
    await signIn(reply, actor.id, actor.orgId)
    return { ok: true }
  })

  // ---- the platform: companies -------------------------------------------------
  app.get('/api/companies', async (req) => {
    platform(req)
    return db.query(`SELECT id, name, slug, active, created_at AS "createdAt", (SELECT count(*) FROM users WHERE org_id = o.id AND active) AS users,
      (SELECT count(*) FROM issues WHERE org_id = o.id) AS tickets FROM orgs o ORDER BY name`)
  })
  app.post('/api/companies', async (req) => {
    const a = platform(req)
    const d = z.object({ ...companyFields, adminName: name, adminEmail: email }).parse(req.body)
    return db.tx(async (q) => {
      const { orgId } = await createCompany(q, d)
      const [u] = await q.query(`INSERT INTO users (name, email, role, lang, org_id) VALUES ($1, $2, 'admin', $3, $4) RETURNING id, email, lang`, [d.adminName, d.adminEmail, d.lang, orgId])
      const link = await passwordLink(q, u.id, 72)
      await audit(q, req, 'company_created', d.company, { id: a.id, orgId })
      return { link, mailed: await mailLink(q, c, 'invited', u, a.name, link) }
    })
  })
  app.patch('/api/companies/:id', async (req) => {
    const a = platform(req), { id } = idParam.parse(req.params)
    const d = z.strictObject({ name, active: z.boolean() }).partial().parse(req.body)
    const [o] = await db.query('UPDATE orgs SET name = coalesce($2, name), active = coalesce($3, active) WHERE id = $1 RETURNING name', [id, d.name ?? null, d.active ?? null])
    if (!o) throw notFound()
    await audit(db, req, d.active === undefined ? 'company_renamed' : d.active ? 'company_on' : 'company_off', o.name, { id: a.id, orgId: id })
    return { ok: true }
  })
  /** Work inside a company as its admin. The company sees this in its own log. */
  app.post('/api/companies/:id/open', async (req) => {
    const a = platform(req), { id } = idParam.parse(req.params)
    const [o] = await db.query('UPDATE sessions SET acting_org = o.id FROM orgs o WHERE token_hash = $1 AND o.id = $2 RETURNING o.name', [hashToken(req.cookies[cookieName]!), id])
    if (!o) throw notFound()
    await audit(db, req, 'support_opened', o.name, { id: a.id, orgId: id })
    return { ok: true }
  })
  app.post('/api/companies/close', async (req) => {
    const a = platform(req)
    await db.query('UPDATE sessions SET acting_org = NULL WHERE token_hash = $1', [hashToken(req.cookies[cookieName]!)])
    if (a.orgId) await audit(db, req, 'support_closed', a.orgName)
    return { ok: true }
  })

  // ---- logs ----------------------------------------------------------------------
  const SIGNIN = ['login', 'login_failed', 'account_locked', 'logout', 'password_set', 'support_opened', 'support_closed']
  app.get('/api/logs', async (req): Promise<{ items: LogEntry[]; next: string | null }> => {
    const a = person(req)
    if (!a.orgId) platform(req)
    else admin(req)
    const f = z.object({ group: z.enum(LOG_GROUPS).optional(), q: z.string().trim().max(200).default(''), cursor: z.coerce.number().int().positive().optional() }).parse(req.query)
    const rows = await (a.orgId ? db.org(a.orgId) : db).query(
      `SELECT l.id::text, l.created_at AS at, l.actor_id AS "actorId", u.name AS actor, l.action, l.target, l.ip, ${a.orgId ? 'NULL' : '(SELECT name FROM orgs WHERE id = l.org_id)'} AS company
       FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id
       WHERE ($1::bigint IS NULL OR l.id < $1) AND ($2::text IS NULL OR (l.action = ANY($3)) = ($2 = 'signin'))
         AND ($4 = '' OR strpos(lower(concat_ws(' ', u.name, u.email, l.target, l.ip)), lower($4)) > 0)
       ORDER BY l.id DESC LIMIT 101`, [f.cursor ?? null, f.group ?? null, SIGNIN, f.q])
    return { items: rows.slice(0, 100), next: rows.length > 100 ? rows[99].id : null }
  })

  app.post('/api/login', strict(30), async (req, reply) => {
    const d = z.object({ email: z.string().max(254), password: z.string().max(128) }).parse(req.body)
    const [u] = await db.query(
      `SELECT u.id, u.password_hash, u.org_id AS "orgId", u.active AND coalesce(o.active, true) AS active, u.locked_until > now() AS locked
       FROM users u LEFT JOIN orgs o ON o.id = u.org_id WHERE lower(u.email) = lower($1)`, [d.email.trim()])
    const ok = (await checkPassword(d.password, u?.password_hash)) && u.active && !u.locked
    if (!ok) {
      const who = { id: u?.id, orgId: u?.orgId }
      await audit(db, req, 'login_failed', d.email.trim(), who)
      if (u && !u.locked) {
        const [n] = await db.query(
          `UPDATE users SET locked_until = CASE WHEN failed_logins + 1 >= 10 THEN now() + interval '15 minutes' END,
             failed_logins = CASE WHEN failed_logins + 1 >= 10 THEN 0 ELSE failed_logins + 1 END WHERE id = $1 RETURNING locked_until`, [u.id])
        if (n.locked_until) await audit(db, req, 'account_locked', d.email.trim(), who)
      }
      throw new HttpError(401, 'bad_login')
    }
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id])
    await signIn(reply, u.id)
    await audit(db, req, 'login', null, u)
    return { ok: true }
  })

  app.post('/api/logout', async (req, reply) => {
    const token = req.cookies[cookieName]
    if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)])
    if (req.actor) await audit(db, req, 'logout')
    reply.clearCookie(cookieName, { path: '/', secure: https })
    return { ok: true }
  })

  app.post('/api/forgot', strict(5), async (req) => {
    const d = z.object({ email }).parse(req.body)
    const [u] = await db.query('SELECT u.id, u.email, u.lang FROM users u LEFT JOIN orgs o ON o.id = u.org_id WHERE lower(u.email) = $1 AND u.active AND coalesce(o.active, true)', [d.email])
    if (u && c.SMTP_HOST) await db.tx(async (q) => mailLink(q, c, 'reset', u, '', await passwordLink(q, u.id, 1)))
    return { ok: true } // the same answer whether or not the account exists
  })

  app.post('/api/reset', strict(10), async (req, reply) => {
    const d = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/), password }).parse(req.body)
    const hash = await hashPassword(d.password)
    const id = await db.tx(async (q) => {
      const [l] = await q.query('DELETE FROM password_links WHERE token_hash = $1 AND expires_at > now() RETURNING user_id', [hashToken(d.token)])
      const [u] = l ? await q.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1 AND active RETURNING id, org_id AS "orgId"', [l.user_id, hash]) : []
      if (!u) throw new HttpError(400, 'link_expired')
      await q.query('DELETE FROM sessions WHERE user_id = $1', [u.id])
      await audit(q, req, 'password_set', null, u)
      return u.id as string
    })
    await signIn(reply, id)
    return { ok: true }
  })

  app.patch('/api/me', strict(20), async (req, reply) => {
    const a = person(req)
    const d = z.strictObject({ name, lang, currentPassword: z.string().max(128), password }).partial().parse(req.body)
    if (d.password) {
      const [u] = await db.query('SELECT password_hash FROM users WHERE id = $1', [a.id])
      if (!(await checkPassword(d.currentPassword ?? '', u.password_hash))) throw new HttpError(400, 'bad_password')
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(d.password)])
      await db.query('DELETE FROM sessions WHERE user_id = $1', [a.id]) // sign out everywhere else
      await signIn(reply, a.id, a.platform ? a.orgId : null)
      await audit(db, req, 'password_set')
    }
    await db.query('UPDATE users SET name = coalesce($2, name), lang = coalesce($3, lang) WHERE id = $1', [a.id, d.name ?? null, d.lang ?? null])
    return { ok: true }
  })

  // ---- tickets ---------------------------------------------------------------
  app.get('/api/issues', async (req) => issues.list(user(req), filterSchema.parse(req.query)))
  app.get('/api/board', async (req) => issues.board(user(req), filterSchema.parse(req.query)))
  app.get('/api/stats', async (req) => issues.stats(user(req), filterSchema.parse(req.query).project))
  app.post('/api/issues', async (req) => issues.create(user(req), createSchema.parse(req.body)))
  app.get('/api/issues/:key', async (req) => issues.detail(user(req), keyParam.parse(req.params).key))
  app.patch('/api/issues/:key', async (req) => issues.update(user(req), keyParam.parse(req.params).key, patchSchema.parse(req.body)))
  app.post('/api/issues/:key/move', async (req) => issues.move(user(req), keyParam.parse(req.params).key, moveSchema.parse(req.body)))
  app.post('/api/issues/:key/comments', async (req) => issues.comment(user(req), keyParam.parse(req.params).key, commentSchema.parse(req.body)))
  app.delete('/api/issues/:key', async (req) => {
    const a = admin(req), { key } = keyParam.parse(req.params)
    for (const id of await issues.remove(a, key)) await unlink(join(uploads, id)).catch(() => {})
    await audit(db, req, 'issue_deleted', key)
    return { ok: true }
  })

  app.post('/api/issues/:key/attachments', strict(60), async (req) => {
    const a = user(req)
    const issue = await issues.find(db.org(a.orgId), a, keyParam.parse(req.params).key)
    const file = await req.file()
    if (!file) throw new HttpError(400, 'invalid')
    const id = randomUUID(), path = join(uploads, id) // the uploaded name is never used on disk
    try {
      await pipeline(file.file, createWriteStream(path, { mode: 0o600 }))
      if (file.file.truncated) throw new HttpError(413, 'too_large')
      const clean = file.filename.replace(/[\p{Cc}\p{Cf}/\\]/gu, '_').slice(-200) || 'file'
      const [row] = await db.org(a.orgId).query(
        `INSERT INTO attachments (id, issue_id, uploader_id, name, size) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, size, created_at AS "createdAt"`,
        [id, issue.id, a.id, clean, file.file.bytesRead])
      return row
    } catch (e) {
      await unlink(path).catch(() => {})
      throw e
    }
  })
  app.get('/api/attachments/:id', async (req, reply) => {
    const a = user(req)
    const company = db.org(a.orgId)
    const [f] = await company.query('SELECT a.id, a.name, a.size, i.key FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id = $1', [idParam.parse(req.params).id])
    if (!f) throw notFound()
    await issues.find(company, a, f.key)
    const path = join(uploads, f.id)
    if (!existsSync(path)) throw notFound()
    // Always a download, never opened as a page on this site.
    reply.headers({
      'content-type': 'application/octet-stream', 'content-length': f.size,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (m) => '%' + m.charCodeAt(0).toString(16))}`,
      'content-security-policy': "default-src 'none'; sandbox",
    })
    return reply.send(createReadStream(path))
  })

  // ---- administration --------------------------------------------------------
  app.post('/api/projects', async (req) => {
    const a = admin(req)
    const d = z.object({ key: projectKey, name, description: z.string().max(500).default(''), portal: z.boolean().default(false) }).parse(req.body)
    const [p] = await db.org(a.orgId).query('INSERT INTO projects (key, name, description, portal) VALUES ($1, $2, $3, $4) RETURNING id, key, name, description, portal', [d.key, d.name, d.description, d.portal])
    await audit(db.org(a.orgId), req, 'project_created', d.key)
    return p
  })
  app.patch('/api/projects/:id', async (req) => {
    const a = admin(req)
    const d = z.strictObject({ name, description: z.string().max(500), portal: z.boolean() }).partial().parse(req.body)
    const [p] = await db.org(a.orgId).query(
      `UPDATE projects SET name = coalesce($2, name), description = coalesce($3, description), portal = coalesce($4, portal) WHERE id = $1 RETURNING id, key, name, description, portal`,
      [idParam.parse(req.params).id, d.name ?? null, d.description ?? null, d.portal ?? null])
    if (!p) throw notFound()
    await audit(db.org(a.orgId), req, 'project_updated', p.key)
    return p
  })

  app.post('/api/users', async (req) => {
    const a = admin(req)
    const d = z.object({ name, email, role: z.enum(ROLES), lang: lang.default('en') }).parse(req.body)
    return db.org(a.orgId).tx(async (q) => {
      const [u] = await q.query('INSERT INTO users (name, email, role, lang, org_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, lang', [d.name, d.email, d.role, d.lang, a.orgId])
      const link = await passwordLink(q, u.id, 72)
      await audit(q, req, 'user_invited', d.email)
      return { link, mailed: await mailLink(q, c, 'invited', u, a.name, link) }
    })
  })
  app.post('/api/users/:id/link', async (req) => {
    const a = admin(req)
    return db.org(a.orgId).tx(async (q) => {
      const [u] = await q.query('SELECT id, email, lang FROM users WHERE id = $1 AND active', [idParam.parse(req.params).id])
      if (!u) throw notFound()
      const link = await passwordLink(q, u.id, 72)
      await audit(q, req, 'password_link', u.email)
      return { link, mailed: await mailLink(q, c, 'invited', u, a.name, link) }
    })
  })
  app.patch('/api/users/:id', async (req) => {
    const a = admin(req)
    const { id } = idParam.parse(req.params)
    const d = z.strictObject({ role: z.enum(ROLES), active: z.boolean() }).partial().parse(req.body)
    return db.org(a.orgId).tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [a.orgId]) // so two admins cannot remove each other at once
      const [u] = await q.query('UPDATE users SET role = coalesce($2, role), active = coalesce($3, active) WHERE id = $1 RETURNING email, active', [id, d.role ?? null, d.active ?? null])
      if (!u) throw notFound()
      if (!(await q.query(`SELECT 1 FROM users WHERE role = 'admin' AND active AND password_hash IS NOT NULL LIMIT 1`)).length) throw new HttpError(400, 'last_admin')
      if (!u.active) for (const t of ['sessions', 'api_tokens', 'password_links']) await q.query(`DELETE FROM ${t} WHERE user_id = $1`, [id])
      await audit(q, req, 'user_updated', `${u.email} (${Object.entries(d).map(([k, v]) => `${k}: ${v}`).join(', ')})`)
      return { ok: true }
    })
  })

  app.get('/api/webhooks', async (req) => { const a = admin(req); return db.org(a.orgId).query('SELECT id, url, active, last_error AS "lastError" FROM webhooks ORDER BY created_at') })
  app.post('/api/webhooks', async (req) => {
    const a = admin(req)
    const { url } = z.object({ url: z.url({ protocol: c.WEBHOOK_ALLOW_PRIVATE ? /^https?$/ : /^https$/ }).max(500) }).parse(req.body)
    const secret = newToken()
    await db.org(a.orgId).query('INSERT INTO webhooks (url, secret) VALUES ($1, $2)', [url, secret])
    await audit(db.org(a.orgId), req, 'webhook_created', url)
    return { secret }
  })
  app.delete('/api/webhooks/:id', async (req) => {
    const a = admin(req)
    await db.org(a.orgId).query('DELETE FROM webhooks WHERE id = $1', [idParam.parse(req.params).id])
    await audit(db.org(a.orgId), req, 'webhook_deleted')
    return { ok: true }
  })

  app.get('/api/tokens', async (req) => db.query('SELECT id, name, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM api_tokens WHERE user_id = $1 ORDER BY created_at', [person(req).id]))
  app.post('/api/tokens', async (req) => {
    const a = person(req), d = z.object({ name }).parse(req.body), token = newToken()
    if (a.platform) throw forbidden() // tokens belong to one company
    await db.query('INSERT INTO api_tokens (user_id, name, token_hash) VALUES ($1, $2, $3)', [a.id, d.name, hashToken(token)])
    await audit(db, req, 'token_created', d.name)
    return { token }
  })
  app.delete('/api/tokens/:id', async (req) => {
    const [t] = await db.query('DELETE FROM api_tokens WHERE id = $1 AND user_id = $2 RETURNING name', [idParam.parse(req.params).id, person(req).id])
    if (t) await audit(db, req, 'token_deleted', t.name)
    return { ok: true }
  })
  app.post('/api/mail/test', strict(5), async (req) => {
    const a = admin(req)
    if (!c.SMTP_HOST) throw new HttpError(400, 'mail_off')
    await enqueue(db, 'mail', { to: a.email, subject: `${c.APP_NAME}: test`, text: 'Your mail server is connected.\nخادم البريد متصل.\n' })
    return { ok: true }
  })

  // ---- health and the web app -------------------------------------------------
  app.get('/healthz', { logLevel: 'silent' }, async () => ({ ok: true }))
  app.get('/readyz', { logLevel: 'silent' }, async () => { await db.query('SELECT 1'); return { ok: true } })

  const dist = resolve(import.meta.dirname, '../web/dist')
  if (existsSync(dist)) {
    await app.register(serveStatic, {
      root: dist, cacheControl: false,
      setHeaders: (res: any, path: string) => res.header
        ? res.header('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache')
        : res.setHeader('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    })
  }
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: 'not_found' }))
  return { app, issues }
}
