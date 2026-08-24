import { NestFactory } from '@nestjs/core'
import { AppModule } from '../src/app.module'
import { AuthService } from '../src/auth/auth.service'
import { PrismaService } from '../src/prisma/prisma.service'
import {
  prepareQaManualAccountAccess,
} from '../src/prisma/qa-manual-account-access'

const parseUsernames = (value: string | undefined): string[] | undefined => {
  if (!value?.trim()) return undefined
  return value.split(',').map((username) => username.trim()).filter(Boolean)
}

async function main(): Promise<void> {
  const password = process.env.QA_MANUAL_ACCOUNT_PASSWORD
  if (!password) throw new Error('QA_MANUAL_ACCOUNT_PASSWORD must be provided through the process environment')

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false })
  try {
    const result = await prepareQaManualAccountAccess({
      database: app.get(PrismaService),
      auth: app.get(AuthService),
      password,
      environment: process.env,
      usernames: parseUsernames(process.env.QA_MANUAL_ACCOUNT_USERNAMES),
    })
    console.info(JSON.stringify({
      database: result.database,
      usernames: result.usernames,
      changedCount: result.changedCount,
    }))
  } finally {
    await app.close()
  }
}

// Keep the CLI alive while Nest finishes asynchronous application-context
// initialization. A pending Promise alone does not keep a Node process alive
// when the configured database has no active socket yet.
const keepAlive = setInterval(() => undefined, 1_000)
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'QA manual account access failed')
  process.exitCode = 1
}).finally(() => {
  clearInterval(keepAlive)
})
