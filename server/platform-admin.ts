// Creates a platform admin, or a new password link for one who is locked out. Prints the link.
//   node server/platform-admin.ts you@example.com "Your Name"
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { hashToken, newToken } from './security.ts'

const [email, name] = process.argv.slice(2)
if (!email?.includes('@')) { console.error('Usage: node server/platform-admin.ts you@example.com "Your Name"'); process.exit(1) }
const c = loadConfig(), db = await openDb(c), token = newToken()
const [old] = await db.query('SELECT id, role FROM users WHERE lower(email) = lower($1)', [email])
if (old && old.role !== 'platform') {
  console.error('That address already belongs to someone in a company. Use a different one for the platform admin.')
} else {
  const id = old?.id ?? (await db.query(`INSERT INTO users (name, email, role) VALUES ($1, lower($2), 'platform') RETURNING id`, [name ?? 'Platform admin', email]))[0].id
  await db.query('UPDATE users SET active = true, failed_logins = 0, locked_until = NULL WHERE id = $1', [id])
  await db.query(`INSERT INTO password_links (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [hashToken(token), id])
  await db.query(`INSERT INTO audit_log (actor_id, action, target) VALUES ($1, 'platform_admin_link', $2)`, [id, email])
  console.log(`Open this link within 1 hour to choose a password:\n${c.PUBLIC_URL.replace(/\/$/, '')}/#reset-${token}`)
}
await db.close()
