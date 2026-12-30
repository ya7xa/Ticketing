import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import multipart from '@fastify/multipart'
import rateLimit from '@fastify/rate-limit'
import serveStatic from '@fastify/static'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { z } from 'zod'
import { LOG_GROUPS, ROLES, type Bootstrap, type LogEntry, type OrgSettings } from '../shared/constants.ts'
import { SAMPLE_ISSUES } from '../shared/sample.ts'
import { PUBLIC_MAIL, checkCode, erase, newHandle, sendCode, useOneCompany } from './accounts.ts'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import { HttpError, forbidden, notFound } from './errors.ts'
import { Files, imageType } from './files.ts'
import { Issues, SPRINT, commentSchema, createSchema, filterSchema, moveSchema, patchSchema } from './issues.ts'
import { enqueue } from './jobs.ts'
import { mailLink, notify, type Actor } from './notify.ts'
import { checkPassword, hashPassword, hashToken, newToken, safeEqual } from './security.ts'

declare module 'fastify' {
  interface FastifyRequest { actor: Person | null; viaToken: boolean }
}

/** A signed-in person. Platform admins have no company until they open one. */
type Person = Omit<Actor, 'orgId'> & { orgId: string | null; orgName: string | null; platform: boolean; handle: string; mailComments: boolean }

const PERSON = `u.id, u.name, u.email, u.lang, u.handle, u.mail_comments AS "mailComments", u.role = 'platform' AS platform, CASE u.role WHEN 'platform' THEN 'admin' ELSE u.role END AS role, o.id AS "orgId", o.name AS "orgName"`
const SESSION_DAYS = 7
const name = z.string().trim().min(1).max(100)
const email = z.string().trim().toLowerCase().max(254).pipe(z.email())
const password = z.string().min(12).max(128)
const lang = z.enum(['en', 'ar'])
const projectKey = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,9}$/)
const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,29}$/)
const idParam = z.object({ id: z.uuid() })
const handle = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{0,28}[a-z0-9]$/).refine((h) => !h.startsWith('deleted-'))
const domain = z.string().trim().toLowerCase().regex(/^(?=.{4,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/)
const code = z.string().trim().regex(/^\d{6}$/)
const challenge = z.string().regex(/^[0-9a-f]{64}$/)
const memberParam = z.object({ id: z.uuid(), userId: z.uuid() })
const day = z.iso.date().nullable()
const keyParam = z.object({ key: z.string().max(30) })

export async function buildApp(db: Db, c: Config) {
  const https = c.PUBLIC_URL.startsWith('https:')
  const cookieName = https ? '__Host-session' : 'session'
  const files = new Files(c), many = c.COMPANIES === 'many'
  if (!many) await useOneCompany(db)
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
  const admins = async (q: Queryable) => { if (!(await q.query(`SELECT 1 FROM users WHERE role = 'admin' AND active AND NOT pending LIMIT 1`)).length) throw new HttpError(400, 'last_admin') }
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
    return token
  }

  // ---- start-up and accounts -----------------------------------------------
  const needsSetup = async (q: Queryable) => !(await q.query('SELECT 1 FROM users LIMIT 1')).length

  app.get('/api/bootstrap', async (req): Promise<Bootstrap> => {
    const a = req.actor
    const base = {
      appName: c.APP_NAME, needsSetup: !a && (await needsSetup(db)), needsSetupToken: !!c.SETUP_TOKEN,
      canRegister: !a && !many && !!(await db.query('SELECT 1 FROM (SELECT self_register, domains FROM orgs ORDER BY created_at, id LIMIT 1) o WHERE self_register AND cardinality(domains) > 0')).length,
      features: { inbound: !!c.IMAP_HOST, testMailbox: c.TEST_MAILBOX_URL ?? null, maxUploadMb: c.MAX_UPLOAD_MB },
      org: a?.orgId ? { id: a.orgId, name: a.orgName! } : null, platform: !!a?.platform,
    }
    if (!a) return { ...base, user: null, users: [], projects: [] }
    if (!a.orgId) return { ...base, user: { ...a, active: true }, users: [], projects: [] }
    const mine = db.as(a as Actor)
    const [users, projects] = await Promise.all([
      a.role === 'admin'
        ? mine.query('SELECT id, name, handle, email, role, active, pending FROM users WHERE deleted_at IS NULL ORDER BY name')
        : mine.query('SELECT id, name, handle, role, active FROM users WHERE deleted_at IS NULL AND id IN (SELECT visible_people()) ORDER BY name'),
      mine.query(`SELECT p.id, p.key, p.name, p.description, p.portal, p.sprints, CASE WHEN $2 = 'admin' THEN 'owner' ELSE m.role END AS role
        FROM projects p LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = $1 ORDER BY p.created_at`, [a.id, a.role]),
    ])
    return { ...base, user: { ...a, active: true }, users, projects }
  })

  const companyFields = { company: name, slug, projectKey, projectName: name, lang: lang.default('en') }
  async function createCompany(q: Queryable, d: { company: string; slug: string; projectKey: string; projectName: string }) {
    const [org] = await q.query('INSERT INTO orgs (name, slug) VALUES ($1, $2) RETURNING id', [d.company, d.slug])
    const [p] = await q.query('INSERT INTO projects (org_id, key, name, portal) VALUES ($1, $2, $3, true) RETURNING id', [org.id, d.projectKey, d.projectName])
    return { orgId: org.id as string, projectId: p.id as string }
  }

  const setupAllowed = async (given: string) => {
    if (c.SETUP_TOKEN && !safeEqual(given, c.SETUP_TOKEN)) throw new HttpError(403, 'bad_setup_token')
    if (!(await needsSetup(db))) throw forbidden()
  }
  /** Proves the first admin's email works before anything is created. */
  app.post('/api/setup/code', strict(10), async (req) => {
    const d = z.object({ email, lang: lang.default('en'), setupToken: z.string().max(200).default('') }).parse(req.body)
    await setupAllowed(d.setupToken)
    return { challenge: await sendCode(db, c, { id: null, email: d.email, lang: d.lang }) }
  })
  app.post('/api/setup', strict(10), async (req, reply) => {
    const d = z.object({ name, email, password, ...companyFields, sample: z.boolean().default(false), setupToken: z.string().max(200).default(''), challenge, code }).parse(req.body)
    await setupAllowed(d.setupToken)
    const proof = await checkCode(db, d.challenge, d.code)
    if (proof.userId || proof.email !== d.email) throw new HttpError(401, 'bad_code')
    const hash = await hashPassword(d.password)
    const { actor, projectId } = await db.tx(async (q) => {
      await q.query('LOCK TABLE users IN EXCLUSIVE MODE')
      if (!(await needsSetup(q))) throw forbidden()
      const { orgId, projectId } = await createCompany(q, d)
      const [u] = await q.query(`INSERT INTO users (name, email, password_hash, role, lang, org_id, handle) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, name, email, lang`,
        [d.name, d.email, hash, many ? 'platform' : 'admin', d.lang, many ? null : orgId, await newHandle(q, orgId, d.email)])
      if (!many) await q.query(`INSERT INTO project_members (project_id, user_id, org_id, role) VALUES ($1, $2, $3, 'owner')`, [projectId, u.id, orgId])
      await audit(q, req, 'setup', d.company, { id: u.id, orgId: many ? null : orgId })
      return { actor: { ...u, role: 'admin', platform: many, orgId } as Actor, projectId }
    })
    if (d.sample) {
      const day = (n: number | null) => (n === null ? null : new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10))
      for (const { due, ...s } of [...SAMPLE_ISSUES].reverse()) await issues.create(actor, { ...s, projectId, dueDate: day(due), assigneeId: null, sprintId: null, points: null, checklist: [] })
    }
    await signIn(reply, actor.id, many ? actor.orgId : null)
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
      const [u] = await q.query(`INSERT INTO users (name, email, role, lang, org_id, handle) VALUES ($1, $2, 'admin', $3, $4, $5) RETURNING id, email, lang`, [d.adminName, d.adminEmail, d.lang, orgId, await newHandle(q, orgId, d.adminEmail)])
      await q.query(`INSERT INTO project_members (project_id, user_id, org_id, role) SELECT id, $1, org_id, 'owner' FROM projects WHERE org_id = $2`, [u.id, orgId])
      await audit(q, req, 'company_created', d.company, { id: a.id, orgId })
      await mailLink(q, c, 'invited', u, a.name, await passwordLink(q, u.id, 72))
      return { email: u.email }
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
  const SIGNIN = ['login', 'login_failed', 'code_failed', 'registered', 'account_locked', 'logout', 'password_set', 'support_opened', 'support_closed']
  app.get('/api/logs', async (req): Promise<{ items: LogEntry[]; next: string | null }> => {
    const a = person(req)
    if (!a.orgId) platform(req)
    else admin(req)
    const f = z.object({ group: z.enum(LOG_GROUPS).optional(), q: z.string().trim().max(200).default(''), cursor: z.coerce.number().int().positive().optional() }).parse(req.query)
    const rows = await (a.orgId ? db.as(a as Actor) : db).query(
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
       , u.email, u.lang FROM users u LEFT JOIN orgs o ON o.id = u.org_id WHERE lower(u.email) = lower($1)`, [d.email.trim()])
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
    return { challenge: await sendCode(db, c, u) } // the password alone opens nothing
  })
  app.post('/api/login/code', strict(30), async (req, reply) => {
    const d = z.object({ challenge, code }).parse(req.body)
    let proof
    try { proof = await checkCode(db, d.challenge, d.code) } catch (e) {
      const [w] = await db.query('SELECT l.email, u.id, u.org_id AS "orgId" FROM login_codes l JOIN users u ON u.id = l.user_id WHERE token_hash = $1', [hashToken(d.challenge)])
      if (w) await audit(db, req, 'code_failed', w.email, w)
      throw e
    }
    const [u] = await db.query(
      `UPDATE users u SET failed_logins = 0, locked_until = NULL WHERE id = $1 AND active AND NOT pending AND (org_id IS NULL OR org_id IN (SELECT id FROM orgs WHERE active)) RETURNING id, org_id AS "orgId"`, [proof.userId])
    if (!u) throw new HttpError(401, 'code_expired')
    await signIn(reply, u.id)
    await audit(db, req, 'login', null, u)
    return { ok: true }
  })

  /** Only for the organisation's own email domain, and only when an admin switched it on. New people see no project until they are added. */
  app.post('/api/register', strict(5), async (req) => {
    const d = z.object({ name, email, lang: lang.default('en') }).parse(req.body)
    const [o] = many ? [] : await db.query('SELECT id, domains FROM orgs WHERE active AND self_register ORDER BY created_at, id LIMIT 1')
    if (!o) throw forbidden()
    if (!o.domains.includes(d.email.split('@')[1])) throw new HttpError(400, 'bad_domain')
    await db.tx(async (q) => {
      let [u] = await q.query('SELECT id, email, lang, pending AND active AS open FROM users WHERE lower(email) = $1', [d.email])
      if (u && !u.open) return
      if (!u) {
        ;[u] = await q.query(`INSERT INTO users (name, email, role, lang, org_id, handle, self_registered) VALUES ($1, $2, 'agent', $3, $4, $5, true) RETURNING id, email, lang`, [d.name, d.email, d.lang, o.id, await newHandle(q, o.id, d.email)])
        await audit(q, req, 'registered', d.email, { id: u.id, orgId: o.id })
      }
      await mailLink(q, c, 'registered', u, '', await passwordLink(q, u.id, 72))
    })
    return { ok: true } // the same answer whether or not the address already has an account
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
    if (u) await db.tx(async (q) => mailLink(q, c, 'reset', u, '', await passwordLink(q, u.id, 1)))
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
    const d = z.strictObject({ name, lang, handle, mailComments: z.boolean(), currentPassword: z.string().max(128), password }).partial().parse(req.body)
    if (d.password) {
      const [u] = await db.query('SELECT password_hash FROM users WHERE id = $1', [a.id])
      if (!(await checkPassword(d.currentPassword ?? '', u.password_hash))) throw new HttpError(400, 'bad_password')
      await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [a.id, await hashPassword(d.password)])
      await db.query('DELETE FROM sessions WHERE user_id = $1', [a.id]) // sign out everywhere else
      await signIn(reply, a.id, a.platform ? a.orgId : null)
      await audit(db, req, 'password_set')
    }
    await db.query('UPDATE users SET name = coalesce($2, name), lang = coalesce($3, lang), handle = coalesce($4, handle), mail_comments = coalesce($5, mail_comments) WHERE id = $1', [a.id, d.name ?? null, d.lang ?? null, d.handle ?? null, d.mailComments ?? null])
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
    const a = user(req), { key } = keyParam.parse(req.params)
    if (req.viaToken) throw forbidden()
    for (const f of await issues.remove(a, key)) await files.remove(f.id, f.store)
    await audit(db, req, 'issue_deleted', key)
    return { ok: true }
  })

  app.put('/api/issues/:key/people/:userId', async (req) => {
    const a = user(req), p = z.object({ key: z.string().max(30), userId: z.uuid() }).parse(req.params)
    const who = await issues.share(a, p.key, p.userId)
    await audit(db.as(a), req, 'ticket_shared', `${p.key.toUpperCase()}: ${who}`)
    return { ok: true }
  })
  app.delete('/api/issues/:key/people/:userId', async (req) => {
    const a = user(req), p = z.object({ key: z.string().max(30), userId: z.uuid() }).parse(req.params)
    const who = await issues.unshare(a, p.key, p.userId)
    await audit(db.as(a), req, 'ticket_unshared', `${p.key.toUpperCase()}: ${who}`)
    return { ok: true }
  })

  /** With ?comment=1 the file waits, visible only to its uploader, until the comment it belongs to is posted. */
  app.post('/api/issues/:key/attachments', strict(60), async (req) => {
    const a = user(req), pending = (req.query as any).comment === '1'
    const issue = await issues.find(db.as(a), keyParam.parse(req.params).key)
    const [n] = await db.as(a).query('SELECT count(*) AS n FROM attachments WHERE issue_id = $1', [issue.id])
    if (n.n >= 500) throw new HttpError(413, 'too_large')
    const file = await req.file()
    if (!file) throw new HttpError(400, 'invalid')
    const data = await file.toBuffer(), id = randomUUID() // the uploaded name is never used in storage
    if (!data.length) throw new HttpError(400, 'invalid')
    const clean = file.filename.replace(/[\p{Cc}\p{Cf}/\\]/gu, '_').slice(-200) || 'file'
    const store = await files.put(id, data)
    try {
      const [row] = await db.as(a).query(
        `INSERT INTO attachments (id, issue_id, uploader_id, name, size, image, store, pending) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, name, size, image IS NOT NULL AS image, comment_id AS "commentId", uploader_id AS "uploaderId", created_at AS "createdAt"`,
        [id, issue.id, a.id, clean, data.length, imageType(data), store, pending])
      return row
    } catch (e) {
      await files.remove(id, store)
      throw e
    }
  })
  app.get('/api/attachments/:id', async (req, reply) => {
    const a = user(req)
    const [f] = await db.as(a).query('SELECT id, name, image, store FROM attachments WHERE id = $1', [idParam.parse(req.params).id])
    if (!f) throw notFound()
    // Checked pictures may be shown in the page. Everything else is always a download, never opened as a page on this site.
    const show = f.image && (req.query as any).view === '1', data = await files.get(f.id, f.store)
    reply.headers({
      'content-type': show ? f.image : 'application/octet-stream', 'content-length': data.length,
      'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name.toWellFormed()).replace(/['()*]/g, (m: string) => '%' + m.charCodeAt(0).toString(16))}`,
      'content-security-policy': "default-src 'none'; sandbox",
      ...(show && { 'cache-control': 'private, max-age=3600' }),
    })
    return reply.send(data)
  })
  app.delete('/api/attachments/:id', async (req) => {
    const a = user(req)
    const f = await db.as(a).tx(async (q) => {
      const [f] = await q.query('SELECT a.id, a.store, a.uploader_id, i.key FROM attachments a JOIN issues i ON i.id = a.issue_id WHERE a.id = $1', [idParam.parse(req.params).id])
      if (!f) throw notFound()
      if (f.uploader_id !== a.id && !(await issues.rights(q, a, await issues.find(q, f.key))).remove) throw forbidden()
      await q.query('DELETE FROM attachments WHERE id = $1', [f.id])
      return f
    })
    await files.remove(f.id, f.store)
    return { ok: true }
  })

  // ---- inbox --------------------------------------------------------------------
  app.get('/api/notifications', async (req) => {
    const a = user(req)
    const items = await db.as(a).query(`SELECT n.id::text, n.kind, u.name AS actor, i.key, i.title, p.key AS "projectKey", p.name AS project, n.read_at IS NOT NULL AS read, n.created_at AS "createdAt"
      FROM notifications n LEFT JOIN users u ON u.id = n.actor_id LEFT JOIN issues i ON i.id = n.issue_id LEFT JOIN projects p ON p.id = n.project_id
      WHERE i.id IS NOT NULL OR p.id IS NOT NULL ORDER BY n.id DESC LIMIT 40`) // nothing about tickets they can no longer open
    return { items, unread: items.filter((i) => !i.read).length }
  })
  app.post('/api/notifications/read', async (req) => {
    const a = user(req), d = z.object({ id: z.coerce.number().int().positive().optional() }).parse(req.body ?? {})
    await db.as(a).query('UPDATE notifications SET read_at = now() WHERE read_at IS NULL AND ($1::bigint IS NULL OR id = $1)', [d.id ?? null])
    return { ok: true }
  })

  // ---- projects, teams and sprints --------------------------------------------------
  /** Project owners and admins. Someone outside the team is told the project does not exist. */
  async function owned(q: Queryable, a: Actor, id: string) {
    const [p] = await q.query(`SELECT p.id, p.key, p.name, m.role FROM projects p LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = $2 WHERE p.id = $1`, [id, a.id])
    if (!p || (a.role !== 'admin' && !p.role)) throw notFound()
    if (a.role !== 'admin' && p.role !== 'owner') throw forbidden()
    return p
  }
  app.get('/api/overview', async (req) => issues.overview(user(req)))
  app.get('/api/projects/:id/backlog', async (req) => issues.backlog(user(req), idParam.parse(req.params).id))
  app.get('/api/projects/:id/members', async (req) => {
    const a = user(req), { id } = idParam.parse(req.params)
    return db.as(a).query(`SELECT u.id, u.name, u.handle, m.role FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY m.role DESC, u.name`, [id])
  })
  /** Names and @names only, for adding a colleague. Emails are for admins. */
  app.get('/api/directory', async (req) => {
    const a = user(req)
    if (a.role === 'requester') throw forbidden()
    return db.as(a).query('SELECT id, name, handle, role FROM users WHERE active AND deleted_at IS NULL ORDER BY name LIMIT 2000')
  })
  app.put('/api/projects/:id/members/:userId', async (req) => {
    const a = user(req), p = memberParam.parse(req.params), d = z.object({ role: z.enum(['owner', 'member']) }).parse(req.body)
    return db.as(a).tx(async (q) => {
      const project = await owned(q, a, p.id)
      const [u] = await q.query('SELECT id, name, role FROM users WHERE id = $1 AND active', [p.userId])
      if (!u) throw notFound()
      if (u.role === 'requester') throw new HttpError(400, 'bad_member')
      const [m] = await q.query('INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (project_id, user_id) DO UPDATE SET role = $3 RETURNING xmax = 0 AS added', [project.id, u.id, d.role])
      if (m.added) await notify(q, c, 'project', { project }, a, [u.id])
      await audit(q, req, 'member_added', `${project.key}: ${u.name} (${d.role})`)
      return { ok: true }
    })
  })
  app.delete('/api/projects/:id/members/:userId', async (req) => {
    const a = user(req), p = memberParam.parse(req.params)
    return db.as(a).tx(async (q) => {
      const project = await owned(q, a, p.id)
      const [u] = await q.query('SELECT id, name, role FROM users WHERE id = $1', [p.userId])
      if (!u) throw notFound()
      // Hand their work back first: after this they can no longer open it.
      if (u.role !== 'admin') await q.query(`UPDATE issues SET assignee_id = NULL, version = version + 1 WHERE project_id = $1 AND assignee_id = $2 AND status <> 'done' AND id NOT IN (SELECT issue_id FROM issue_people WHERE user_id = $2)`, [p.id, u.id])
      await audit(q, req, 'member_removed', `${project.key}: ${u.name}`)
      await q.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [p.id, u.id])
      return { ok: true }
    })
  })

  const sprintFields = { name, goal: z.string().trim().max(500), startsOn: day, endsOn: day }
  const inOrder = (d: { startsOn?: string | null; endsOn?: string | null }) => !d.startsOn || !d.endsOn || d.startsOn <= d.endsOn
  app.post('/api/projects/:id/sprints', async (req) => {
    const a = user(req), { id } = idParam.parse(req.params)
    const d = z.strictObject({ ...sprintFields, goal: sprintFields.goal.default(''), startsOn: day.default(null), endsOn: day.default(null) }).refine(inOrder).parse(req.body)
    return db.as(a).tx(async (q) => {
      await owned(q, a, id)
      return (await q.query(`INSERT INTO sprints (project_id, name, goal, starts_on, ends_on) VALUES ($1, $2, $3, $4, $5) RETURNING ${SPRINT}`, [id, d.name, d.goal, d.startsOn, d.endsOn]))[0]
    })
  })
  async function sprint(req: FastifyRequest, run: (q: Queryable, s: { id: string; projectId: string; state: string }) => Promise<unknown>) {
    const a = user(req)
    return db.as(a).tx(async (q) => {
      const [s] = await q.query(`SELECT ${SPRINT} FROM sprints WHERE id = $1 FOR UPDATE`, [idParam.parse(req.params).id])
      if (!s) throw notFound()
      await owned(q, a, s.projectId)
      await run(q, s)
      return { ok: true }
    })
  }
  app.patch('/api/sprints/:id', async (req) => {
    const d = z.strictObject(sprintFields).refine(inOrder).parse(req.body)
    return sprint(req, (q, s) => q.query('UPDATE sprints SET name = $2, goal = $3, starts_on = $4, ends_on = $5 WHERE id = $1', [s.id, d.name, d.goal, d.startsOn, d.endsOn]))
  })
  app.post('/api/sprints/:id/start', async (req) => sprint(req, async (q, s) => {
    if (s.state !== 'planned') throw new HttpError(400, 'invalid')
    if ((await q.query(`SELECT 1 FROM sprints WHERE project_id = $1 AND state = 'active'`, [s.projectId])).length) throw new HttpError(409, 'sprint_running')
    await q.query(`UPDATE sprints SET state = 'active', starts_on = coalesce(starts_on, (now() AT TIME ZONE 'Asia/Muscat')::date) WHERE id = $1`, [s.id])
  }))
  /** Finished tickets stay with the sprint. The rest move to another sprint or back to the backlog. */
  app.post('/api/sprints/:id/complete', async (req) => {
    const d = z.object({ moveTo: z.uuid().nullable().default(null) }).parse(req.body ?? {})
    return sprint(req, async (q, s) => {
      if (s.state !== 'active') throw new HttpError(400, 'invalid')
      if (d.moveTo && !(await q.query(`SELECT 1 FROM sprints WHERE id = $1 AND project_id = $2 AND state = 'planned'`, [d.moveTo, s.projectId])).length) throw new HttpError(400, 'invalid')
      await q.query(`UPDATE issues SET sprint_id = $2, version = version + 1 WHERE sprint_id = $1 AND status <> 'done'`, [s.id, d.moveTo])
      await q.query(`UPDATE sprints SET state = 'done', completed_at = now() WHERE id = $1`, [s.id])
    })
  })
  app.delete('/api/sprints/:id', async (req) => sprint(req, async (q, s) => {
    if (s.state !== 'planned') throw new HttpError(400, 'invalid')
    await q.query('UPDATE issues SET sprint_id = NULL, version = version + 1 WHERE sprint_id = $1', [s.id])
    await q.query('DELETE FROM sprints WHERE id = $1', [s.id])
  }))

  // ---- administration --------------------------------------------------------
  const PROJECT = 'id, key, name, description, portal, sprints'
  app.post('/api/projects', async (req) => {
    const a = admin(req)
    const d = z.object({ key: projectKey, name, description: z.string().max(500).default(''), portal: z.boolean().default(false), sprints: z.boolean().default(false), ownerId: z.uuid().optional() }).parse(req.body)
    return db.as(a).tx(async (q) => {
      const [p] = await q.query(`INSERT INTO projects (key, name, description, portal, sprints) VALUES ($1, $2, $3, $4, $5) RETURNING ${PROJECT}`, [d.key, d.name, d.description, d.portal, d.sprints])
      const owner = d.ownerId ?? (a.platform ? null : a.id)
      if (owner) {
        const [u] = await q.query(`SELECT id FROM users WHERE id = $1 AND active AND role <> 'requester'`, [owner])
        if (!u) throw new HttpError(400, 'bad_member')
        await q.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')`, [p.id, owner])
        await notify(q, c, 'project', { project: p }, a, [owner])
      }
      await audit(q, req, 'project_created', d.key)
      return p
    })
  })
  app.patch('/api/projects/:id', async (req) => {
    const a = user(req), { id } = idParam.parse(req.params)
    const d = z.strictObject({ name, description: z.string().max(500), portal: z.boolean(), sprints: z.boolean() }).partial().parse(req.body)
    return db.as(a).tx(async (q) => {
      await owned(q, a, id)
      const [p] = await q.query(`UPDATE projects SET name = coalesce($2, name), description = coalesce($3, description), portal = coalesce($4, portal), sprints = coalesce($5, sprints) WHERE id = $1 RETURNING ${PROJECT}`,
        [id, d.name ?? null, d.description ?? null, d.portal ?? null, d.sprints ?? null])
      await audit(q, req, 'project_updated', `${p.key} (${Object.entries(d).filter(([k]) => k !== 'description').map(([k, v]) => `${k}: ${v}`).join(', ')})`)
      return p
    })
  })

  app.get('/api/settings', async (req): Promise<OrgSettings> => (await db.query('SELECT name, domains, self_register AS "selfRegister", private_mail AS "privateMail" FROM orgs WHERE id = $1', [admin(req).orgId]))[0])
  app.patch('/api/settings', async (req) => {
    const a = admin(req)
    const d = z.strictObject({ name, domains: z.array(domain).max(10), selfRegister: z.boolean(), privateMail: z.boolean() }).parse(req.body)
    if (d.selfRegister && (!d.domains.length || d.domains.some((x) => PUBLIC_MAIL.has(x)))) throw new HttpError(400, 'public_domain')
    await db.query('UPDATE orgs SET name = $2, domains = $3::text[], self_register = $4, private_mail = $5 WHERE id = $1', [a.orgId, d.name, [...new Set(d.domains)], d.selfRegister, d.privateMail])
    await audit(db, req, 'settings_updated', `domains: ${d.domains.join(' ') || '-'}, self-registration: ${d.selfRegister}, private email: ${d.privateMail}`)
    return { ok: true }
  })
  /** Staff must use the organisation's own email domain, when one is set. */
  async function allowedDomain(a: Actor, address: string, role: string) {
    if (role === 'requester') return
    const [o] = await db.query('SELECT domains FROM orgs WHERE id = $1', [a.orgId])
    if (o.domains.length && !o.domains.includes(address.split('@')[1])) throw new HttpError(400, 'bad_domain')
  }

  app.post('/api/users', async (req) => {
    const a = admin(req)
    const d = z.object({ name, email, role: z.enum(ROLES), lang: lang.default('en') }).parse(req.body)
    await allowedDomain(a, d.email, d.role)
    return db.as(a).tx(async (q) => {
      const [u] = await q.query('INSERT INTO users (name, email, role, lang, org_id, handle) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email, lang', [d.name, d.email, d.role, d.lang, a.orgId, await newHandle(q, a.orgId, d.email)])
      await audit(q, req, 'user_invited', d.email)
      // The link goes only to that inbox. Nobody else sees it, so using it proves the email works.
      await mailLink(q, c, 'invited', u, a.name, await passwordLink(q, u.id, 72))
      return { id: u.id, email: u.email }
    })
  })
  app.post('/api/users/:id/link', async (req) => {
    const a = admin(req)
    return db.as(a).tx(async (q) => {
      const [u] = await q.query('SELECT id, email, lang FROM users WHERE id = $1 AND active', [idParam.parse(req.params).id])
      if (!u) throw notFound()
      await audit(q, req, 'password_link', u.email)
      await mailLink(q, c, 'invited', u, a.name, await passwordLink(q, u.id, 72))
      return { email: u.email }
    })
  })
  app.patch('/api/users/:id', async (req) => {
    const a = admin(req)
    const { id } = idParam.parse(req.params)
    const d = z.strictObject({ role: z.enum(ROLES), active: z.boolean() }).partial().parse(req.body)
    const [old] = await db.as(a).query('SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL', [id])
    if (!old) throw notFound()
    if (d.role) await allowedDomain(a, old.email, d.role)
    return db.as(a).tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [a.orgId]) // so two admins cannot remove each other at once
      const [u] = await q.query('UPDATE users SET role = coalesce($2, role), active = coalesce($3, active) WHERE id = $1 RETURNING email, active', [id, d.role ?? null, d.active ?? null])
      if (d.role === 'requester') {
        await q.query('DELETE FROM project_members WHERE user_id = $1', [id])
        await q.query('UPDATE issues SET assignee_id = NULL, version = version + 1 WHERE assignee_id = $1', [id])
      }
      if (!u) throw notFound()
      await admins(q)
      if (!u.active) for (const t of ['sessions', 'api_tokens', 'password_links']) await q.query(`DELETE FROM ${t} WHERE user_id = $1`, [id])
      await audit(q, req, 'user_updated', `${u.email} (${Object.entries(d).map(([k, v]) => `${k}: ${v}`).join(', ')})`)
      return { ok: true }
    })
  })

  app.delete('/api/users/:id', async (req) => {
    const a = admin(req), { id } = idParam.parse(req.params)
    if (id === a.id) throw new HttpError(400, 'not_yourself')
    return db.as(a).tx(async (q) => {
      await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [a.orgId])
      const [u] = await q.query('SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL', [id])
      if (!u) throw notFound()
      await erase(q, id)
      await admins(q)
      await audit(q, req, 'user_deleted', u.email)
      return { ok: true }
    })
  })

  app.get('/api/webhooks', async (req) => { const a = admin(req); return db.as(a).query('SELECT id, url, active, last_error AS "lastError" FROM webhooks ORDER BY created_at') })
  app.post('/api/webhooks', async (req) => {
    const a = admin(req)
    const { url } = z.object({ url: z.url({ protocol: c.WEBHOOK_ALLOW_PRIVATE ? /^https?$/ : /^https$/ }).max(500) }).parse(req.body)
    const secret = newToken()
    await db.as(a).query('INSERT INTO webhooks (url, secret) VALUES ($1, $2)', [url, secret])
    await audit(db.as(a), req, 'webhook_created', url)
    return { secret }
  })
  app.delete('/api/webhooks/:id', async (req) => {
    const a = admin(req)
    await db.as(a).query('DELETE FROM webhooks WHERE id = $1', [idParam.parse(req.params).id])
    await audit(db.as(a), req, 'webhook_deleted')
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
  return { app, issues, files }
}
