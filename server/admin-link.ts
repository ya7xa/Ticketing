// For an admin who is locked out, or whose email no longer works. Prints a link to choose a password and signs them in.
//   node server/admin-link.ts you@example.com                      a new link for an existing admin
//   node server/admin-link.ts old@example.com new@example.com      also changes that admin's email
import { newHandle } from './accounts.ts'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { hashToken, newToken } from './security.ts'

const [email, change] = process.argv.slice(2).map((s) => s.toLowerCase())
if (!email?.includes('@')) { console.error('Usage: node server/admin-link.ts you@example.com [new-address@example.com]'); process.exit(1) }
const c = loadConfig(), db = await openDb(c), token = newToken()
let [u] = await db.query('SELECT id, role, org_id FROM users WHERE lower(email) = $1', [email])
if (!u && c.COMPANIES === 'many') [u] = await db.query(`INSERT INTO users (name, email, role, handle) VALUES ('Platform admin', $1, 'platform', $2) RETURNING id, role, org_id`, [email, await newHandle(db, null, email)])
if (!u || !['admin', 'platform'].includes(u.role)) {
  const admins = await db.query(`SELECT email FROM users WHERE role IN ('admin', 'platform') AND deleted_at IS NULL`)
  console.error(`No admin has that address. Admins: ${admins.map((a) => a.email).join(', ') || 'none yet, open the site to set it up'}`)
} else {
  await db.query('UPDATE users SET active = true, failed_logins = 0, locked_until = NULL, email = coalesce($2, email) WHERE id = $1', [u.id, change?.includes('@') ? change : null])
  await db.query('DELETE FROM password_links WHERE user_id = $1', [u.id])
  await db.query(`INSERT INTO password_links (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [hashToken(token), u.id])
  await db.query(`INSERT INTO audit_log (org_id, actor_id, action, target) VALUES ($1, $2, 'admin_link', $3)`, [u.org_id, u.id, change ? `${email} > ${change}` : email])
  console.log(`Open this link within 1 hour to choose a password:\n${c.PUBLIC_URL.replace(/\/$/, '')}/#reset-${token}`)
}
await db.close()
