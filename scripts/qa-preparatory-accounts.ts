import { PrismaClient } from '@prisma/client'
// The deployment bundle contains compiled application code rather than the
// TypeScript source tree, so use the same compiled password service that the
// API uses at runtime. This keeps the QA utility runnable from a release.
import { PasswordService } from '../dist/auth/password.service'

export const QA_PREPARATORY_ACCOUNTS = [
  ['202699990021', 'QA 预备成员 21'],
  ['202699990022', 'QA 预备成员 22'],
  ['202699990023', 'QA 预备成员 23'],
  ['202699990024', 'QA 预备成员 24'],
  ['202699990025', 'QA 预备成员 25'],
] as const

const expectedDatabase = 'hsd_test'

function requiredPassword(): string {
  const password = process.env.QA_PREPARATORY_PASSWORD?.trim()
  if (!password || password.length < 8) {
    throw new Error('QA_PREPARATORY_PASSWORD must be provided and contain at least 8 characters')
  }
  return password
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('Preparatory QA account creation is disabled in production')
  const password = requiredPassword()
  const prisma = new PrismaClient()
  try {
    const databaseRows = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`
    if (databaseRows[0]?.database !== expectedDatabase) {
      throw new Error(`Preparatory QA account creation is restricted to ${expectedDatabase}`)
    }
    const usernames = QA_PREPARATORY_ACCOUNTS.map(([username]) => username)
    const existing = await prisma.account.findMany({ where: { username: { in: usernames } }, select: { username: true } })
    if (existing.length) throw new Error(`Refusing to overwrite existing QA account(s): ${existing.map((row) => row.username).join(', ')}`)
    const duplicatePeople = await prisma.person.findMany({ where: { studentId: { in: usernames } }, select: { studentId: true } })
    if (duplicatePeople.length) throw new Error(`Refusing to overwrite existing person(s): ${duplicatePeople.map((row) => row.studentId).join(', ')}`)

    const passwordHash = await new PasswordService().hash(password)
    const created = await prisma.$transaction(async (tx) => {
      const rows: Array<{ username: string; personId: string }> = []
      for (const [username, name] of QA_PREPARATORY_ACCOUNTS) {
        const person = await tx.person.create({
          data: { name, studentId: username, grade: '2026', className: 'QA 测试班', status: 'PREPARATORY' },
          select: { id: true, studentId: true },
        })
        const account = await tx.account.create({
          data: { personId: person.id, username, passwordHash, status: 'ENABLED', adminLevel: 'MEMBER', mustChangePassword: false },
          select: { username: true },
        })
        rows.push({ username: account.username, personId: person.id })
      }
      return rows
    })
    console.info(JSON.stringify({ database: expectedDatabase, created }))
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Preparatory QA account creation failed')
  process.exitCode = 1
})
