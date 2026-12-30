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
  PROCESS: z.enum(['all', 'web', 'worker']).default('all'), // run screens and background work together or in separate containers
  LOG_DAYS: z.coerce.number().int().min(30).default(365), // how long sign-in and admin logs are kept
  DATA_DIR: z.string().default('./data'),
  MAIL_SECRET: z.string().min(32).optional(), // required with IMAP: signs reply addresses
  SETUP_TOKEN: z.string().min(16).optional(), // required to create the first admin when not on localhost
  TRUST_PROXY: flag.default(false),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(100).default(10),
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

export type Config = z.infer<typeof schema>

export function loadConfig(overrides: Record<string, string | undefined> = {}): Config {
  const raw: Record<string, string> = {}
  for (const [k, v] of Object.entries({ ...process.env, ...overrides })) if (v) raw[k] = v
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new Error('Check your .env file:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'))
  }
  const c = parsed.data
  if (c.IMAP_HOST && !c.MAIL_SECRET) throw new Error('Check your .env file:\n  MAIL_SECRET is required when IMAP_HOST is set')
  const host = new URL(c.PUBLIC_URL).hostname
  if (!['localhost', '127.0.0.1'].includes(host) && !c.SETUP_TOKEN) {
    throw new Error('Check your .env file:\n  SETUP_TOKEN is required when PUBLIC_URL is not localhost, so a stranger cannot claim the admin account')
  }
  return c
}
