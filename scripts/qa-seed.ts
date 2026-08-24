import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { assertQaCoverageMatchesAppModule } from '../src/prisma/qa-coverage'
import { runQaSeed } from '../src/prisma/qa-seed'

async function main(): Promise<void> {
  const appModuleSource = await readFile(resolve(process.cwd(), 'src/app.module.ts'), 'utf8')
  assertQaCoverageMatchesAppModule(appModuleSource)

  const prisma = new PrismaClient()
  try {
    const summary = await runQaSeed(prisma)
    console.info(`QA fixture seed completed: ${JSON.stringify(summary)}`)
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'QA fixture seed failed')
  process.exitCode = 1
})
