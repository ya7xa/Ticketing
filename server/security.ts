import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const N = 65536, R = 8, P = 2 // 64 MB per hash, an OWASP-recommended scrypt setting

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((ok, fail) =>
    scrypt(password.normalize('NFKC'), salt, 32, { N, r: R, p: P, maxmem: 160 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key))),
  )
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`
}

const DUMMY = `scrypt$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`

/** Does the same work when the account does not exist, so timing does not reveal who has one. */
export async function checkPassword(password: string, stored: string | null | undefined) {
  const [, salt, key] = (stored ?? DUMMY).split('$')
  const same = timingSafeEqual(await derive(password, Buffer.from(salt!, 'base64')), Buffer.from(key!, 'base64'))
  return same && !!stored
}

export const newToken = () => randomBytes(32).toString('hex')
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')
export const sign = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex')
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(hashToken(a)), y = Buffer.from(hashToken(b))
  return timingSafeEqual(x, y)
}
