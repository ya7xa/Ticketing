import { randomInt } from 'node:crypto'
import type { Config } from './config.ts'
import type { Db, Queryable } from './db.ts'
import { HttpError } from './errors.ts'
import { mailCode } from './notify.ts'
import { hashToken, newToken, safeEqual } from './security.ts'

/** Mail providers anyone can join. Opening registration to one of these would open it to the world. */
export const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'yandex.com', 'zoho.com'])

/** The @name people are mentioned by. Made from their email and unique in the organisation. */
export async function newHandle(q: Queryable, orgId: string | null, email: string) {
  const base = (email.split('@')[0]!.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user').slice(0, 24).padEnd(2, '0')
  const taken = new Set((await q.query('SELECT handle FROM users WHERE org_id IS NOT DISTINCT FROM $1 AND starts_with(handle, $2)', [orgId, base])).map((r) => r.handle))
  for (let n = 1; ; n++) { const h = n === 1 ? base : `${base}-${n}`; if (!taken.has(h)) return h }
}

const TRIES = 5, CODES = 5 // five guesses a code and five codes in 15 minutes: a 1 in 40,000 chance, even for someone with the password

/** Emails a six-digit code. The returned token ties the code to this browser. */
export async function sendCode(db: Db, c: Config, to: { id: string | null; email: string; lang: string }) {
  const token = newToken(), code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [to.email])
    const [n] = await q.query(`SELECT count(*) AS n FROM login_codes WHERE email = $1 AND created_at > now() - interval '15 minutes'`, [to.email])
    if (n.n >= CODES) throw new HttpError(429, 'slow_down')
    await q.query('UPDATE login_codes SET used = true WHERE email = $1 AND NOT used', [to.email]) // only the newest code works
    await q.query(`INSERT INTO login_codes (token_hash, user_id, email, code_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`, [hashToken(token), to.id, to.email, hashToken(token + code)])
    await mailCode(q, c, to, code)
  })
  return token
}

/** Works once. A wrong guess is counted before it is compared, so guesses cannot be raced. */
export async function checkCode(db: Db, token: string, code: string): Promise<{ userId: string | null; email: string }> {
  const [row] = await db.query(
    `UPDATE login_codes SET attempts = attempts + 1 WHERE token_hash = $1 AND NOT used AND expires_at > now() AND attempts < $2 RETURNING user_id AS "userId", email, code_hash`, [hashToken(token), TRIES])
  if (!row) throw new HttpError(401, 'code_expired')
  if (!safeEqual(hashToken(token + code), row.code_hash)) throw new HttpError(401, 'bad_code')
  const [won] = await db.query('UPDATE login_codes SET used = true WHERE token_hash = $1 AND NOT used RETURNING 1', [hashToken(token)])
  if (!won) throw new HttpError(401, 'code_expired')
  return row
}

/** An installation that used to have a platform admin but now serves one organisation: make them its admin. */
export async function useOneCompany(db: Db) {
  await db.tx(async (q) => {
    const [org] = await q.query('SELECT id FROM orgs ORDER BY created_at, id LIMIT 1')
    if (!org) return
    for (const u of await q.query(`SELECT id, email FROM users WHERE role = 'platform' FOR UPDATE`)) {
      await q.query(`UPDATE users SET role = 'admin', org_id = $2, handle = $3 WHERE id = $1`, [u.id, org.id, await newHandle(q, org.id, u.email)])
      await q.query(`INSERT INTO project_members (project_id, user_id, org_id, role) SELECT id, $1, org_id, 'owner' FROM projects WHERE org_id = $2 ON CONFLICT DO NOTHING`, [u.id, org.id])
    }
  })
}

/** Removes a person for good. Their tickets and comments stay, under "Deleted person", without their name or email. */
export async function erase(q: Queryable, id: string) {
  await q.query('UPDATE issues SET assignee_id = NULL, version = version + 1 WHERE assignee_id = $1', [id])
  for (const t of ['project_members', 'issue_people', 'sessions', 'api_tokens', 'password_links']) await q.query(`DELETE FROM ${t} WHERE user_id = $1`, [id])
  await q.query(`UPDATE users SET name = '-', email = 'deleted-' || id || '@invalid', handle = 'deleted-' || id, password_hash = NULL, active = false, deleted_at = now() WHERE id = $1`, [id])
}
