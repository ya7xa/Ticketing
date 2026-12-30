import { z } from 'zod'
import { existsSync } from 'node:fs'

if (existsSync('.env')) process.loadEnvFile('.env')

const flag = z.enum(['true', 'false']).transform((v) => v === 'true')
const schema = z.object({
  APP_NAME: z.string().default('Tadhkira'),
  PUBLIC_URL: z.url().default('http://localhost:3000'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().optional(), // empty = built-in database in DATA_DIR
  DB_POOL: z.coerce.number().int().min(1).default(20),
  COMPANIES: z.enum(['one', 'many']).default('one'), // 'many' turns on the platform admin and separate companies
  PROCESS: z.enum(['all', 'web', 'worker']).default('all'), // run screens and background work together or in separate containers
  LOG_DAYS: z.coerce.number().int().min(30).default(365), // how long sign-in and admin logs are kept
  DATA_DIR: z.string().default('./data'),
  MAIL_SECRET: z.string().min(32).optional(), // required with IMAP: signs reply addresses
  SETUP_TOKEN: z.string().min(16).optional(), // required to create the first admin when not on localhost
  TRUST_PROXY: flag.default(false),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(100).default(10),
  FILES_KEY: z.string().regex(/^[0-9a-f]{64}$/).optional(), // encrypts stored files; empty = made once in DATA_DIR/files.key
  S3_ENDPOINT: z.url().optional(), // S3-style storage, local or AWS; empty = the folder DATA_DIR/uploads
  S3_BUCKET: z.string().default('tadhkira'),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  TEST_MAILBOX_URL: z.url().optional(), // shown on sign-in while mail goes to the test mailbox
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_SECURE: flag.default(false),
  SMTP_REQUIRE_TLS: flag.default(true),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().default('support@example.com'),
  IMAP_HOST: z.string().optional(),
  IMAP_PORT: z.coerce.number().int().default(993),
  IMAP_SECURE: flag.default(true),
  IMAP_USER: z.string().optional(),
  IMAP_PASS: z.string().optional(),
  IMAP_ACCEPT_UNKNOWN: flag.default(false), // let strangers open tickets by writing to name+company@domain
  IMAP_POLL_SECONDS: z.coerce.number().int().min(10).default(60),
  WEBHOOK_ALLOW_PRIVATE: flag.default(false),
  RATE_LIMIT: z.coerce.number().int().min(60).default(3000), // requests a minute from one address; an office often shares one
  LOG_LEVEL: z.string().default('info'),
})

export type Config = z.infer<typeof schema> & { local: boolean }

export function loadConfig(overrides: Record<string, string | undefined> = {}): Config {
  const raw: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...process.env, ...overrides })) if (v) raw[k] = v
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new Error('Check your .env file:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'))
  }
  const c: Config = { ...parsed.data, local: ['localhost', '127.0.0.1'].includes(new URL(parsed.data.PUBLIC_URL).hostname) }
  if (c.SMTP_HOST === 'mailbox') Object.assign(c, { SMTP_PORT: 1025, SMTP_SECURE: false, SMTP_REQUIRE_TLS: false, SMTP_USER: undefined })
  else c.TEST_MAILBOX_URL = undefined
  if (c.IMAP_HOST && !c.MAIL_SECRET) throw new Error('Check your .env file:\n  MAIL_SECRET is required when IMAP_HOST is set')
  if (!c.local && (!c.SMTP_HOST || c.SMTP_HOST === 'mailbox')) {
    throw new Error('Check your .env file:\n  SMTP_HOST is required when PUBLIC_URL is not localhost: sign-in codes and invitations are sent by email')
  }
  if (c.S3_ENDPOINT && !(c.S3_ACCESS_KEY && c.S3_SECRET_KEY)) throw new Error('Check your .env file:\n  S3_ACCESS_KEY and S3_SECRET_KEY are required with S3_ENDPOINT')
  if (!c.local && !c.SETUP_TOKEN) {
    throw new Error('Check your .env file:\n  SETUP_TOKEN is required when PUBLIC_URL is not localhost, so a stranger cannot claim the admin account')
  }
  return c
}
