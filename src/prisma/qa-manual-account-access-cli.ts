import { NestFactory } from '@nestjs/core'
import { AppModule } from '../app.module'
import { AuthService } from '../auth/auth.service'
import { PrismaService } from './prisma.service'
import { prepareQaManualAccountAccess } from './qa-manual-account-access'

const parseUsernames = (value: string | undefined): string[] | undefined => {
  if (!value?.trim()) return undefined
  return value.split(',').map((username) => username.trim()).filter(Boolean)
}

export async function runQaManualAccountAccessCli(): Promise<void> {
  // A pending Promise does not keep Node alive while Nest initializes its
  // asynchronous providers. Keep this short-lived handle until the context
  // is closed or initialization fails.
  const keepAlive = setInterval(() => undefined, 1_000)
  try {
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
  } finally {
    clearInterval(keepAlive)
  }
}
