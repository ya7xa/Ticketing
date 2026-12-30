import { buildApp } from './app.ts'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { startInbound } from './inbound.ts'
import { startWorker } from './jobs.ts'

try {
  const c = loadConfig()
  const db = await openDb(c)
  const { app, issues, files } = await buildApp(db, c)
  const work = c.PROCESS !== 'web'
  const stopWorker = work ? startWorker(db, c, app.log, files) : async () => {}
  const stopInbound = work && c.IMAP_HOST ? startInbound(db, c, issues, app.log) : () => {}
  if (c.PROCESS === 'worker') app.log.info('background worker is running')
  else {
    await app.listen({ host: c.HOST, port: c.PORT })
    console.log(`\n  ${c.APP_NAME} is running at ${c.PUBLIC_URL}  (database: ${db.kind})\n`)
  }

  let closing = false
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, async () => {
      if (closing) return
      closing = true
      setTimeout(() => process.exit(1), 15_000).unref()
      stopInbound()
      await app.close()
      await stopWorker()
      await db.close()
      process.exit(0)
    })
  }
} catch (e) {
  console.error('\n' + (e as Error).message + '\n')
  process.exit(1)
}
