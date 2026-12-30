import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { AwsClient } from 'aws4fetch'
import type { Config } from './config.ts'
import { HttpError } from './errors.ts'

/**
 * Keeps uploaded files in S3-style storage (the local "files" container, or AWS) or in a plain folder.
 * Every file is encrypted here first (AES-256-GCM), so whoever runs or copies the storage cannot read it.
 */
export class Files {
  private dir: string
  private key: Buffer
  private s3: AwsClient | null
  private base: string
  private ready: Promise<void> | null = null

  constructor(c: Config) {
    this.dir = resolve(c.DATA_DIR === 'memory://' ? './data/test' : c.DATA_DIR, 'uploads')
    mkdirSync(this.dir, { recursive: true })
    const path = join(this.dir, '..', 'files.key')
    if (!c.FILES_KEY && !existsSync(path)) try { writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }) } catch (e: any) { if (e.code !== 'EEXIST') throw e }
    this.key = Buffer.from(c.FILES_KEY ?? readFileSync(path, 'utf8').trim(), 'hex')
    this.s3 = c.S3_ENDPOINT ? new AwsClient({ accessKeyId: c.S3_ACCESS_KEY!, secretAccessKey: c.S3_SECRET_KEY!, region: c.S3_REGION, service: 's3', retries: 2 }) : null
    this.base = `${c.S3_ENDPOINT?.replace(/\/$/, '')}/${c.S3_BUCKET}`
  }

  /** The id is ours, never the uploaded name. Returns where it went. */
  async put(id: string, data: Buffer): Promise<'s3' | 'disk'> {
    const iv = randomBytes(12), box = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 }).setAAD(Buffer.from(id))
    const body = Buffer.concat([iv, box.update(data), box.final(), box.getAuthTag()])
    if (!this.s3) { await writeFile(join(this.dir, id), body, { mode: 0o600 }); return 'disk' }
    this.ready ??= this.bucket().catch((e) => { this.ready = null; throw e })
    await this.ready
    await this.call('PUT', '/' + id, body)
    return 's3'
  }

  async get(id: string, store: string): Promise<Buffer> {
    let raw: Buffer
    if (store === 's3') raw = Buffer.from(await (await this.call('GET', '/' + id)).arrayBuffer())
    else raw = await readFile(join(this.dir, id)).catch(() => { throw new HttpError(404, 'not_found') })
    try {
      const box = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(id)).setAuthTag(raw.subarray(-16))
      return Buffer.concat([box.update(raw.subarray(12, -16)), box.final()])
    } catch {
      if (store === 'plain') return raw // files from before encryption was added
      throw new Error(`File ${id} does not match the key or was changed`)
    }
  }

  async remove(id: string, store: string) {
    if (store === 's3') await this.call('DELETE', '/' + id).catch(() => {})
    else await unlink(join(this.dir, id)).catch(() => {})
  }

  private async bucket() {
    const r = await this.s3!.fetch(this.base, { method: 'PUT' })
    if (!r.ok && r.status !== 409) throw new Error(`File storage answered ${r.status}`)
  }
  private async call(method: string, path: string, body?: Buffer) {
    if (!this.s3) throw new Error('S3_ENDPOINT is not set, but this file is in S3 storage')
    const r = await this.s3.fetch(this.base + path, { method, body: body as any, signal: AbortSignal.timeout(30_000) })
    if (!r.ok) { await r.body?.cancel(); throw r.status === 404 ? new HttpError(404, 'not_found') : new Error(`File storage answered ${r.status}`) }
    return r
  }
}

/** Looks at the bytes, not the name. Only these four kinds are ever shown inside a page. */
export function imageType(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}
