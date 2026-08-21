import { PrismaClient } from '@prisma/client'
import { bootstrapPhaseOne } from './phase-one-seed'

async function main(): Promise<void> {
  const prisma = new PrismaClient()
  try {
    await bootstrapPhaseOne(prisma)
    console.info('Phase-one database bootstrap completed.')
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Database bootstrap failed')
  process.exitCode = 1
})
