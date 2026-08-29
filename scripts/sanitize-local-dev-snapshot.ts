import { readFile } from 'node:fs/promises'
import { PrismaClient } from '@prisma/client'
import * as argon2 from 'argon2'

const prisma = new PrismaClient()
const targetDatabase = new URL(process.env.DATABASE_URL ?? '').pathname.slice(1)
const localUsername = process.env.LOCAL_DEV_USERNAME?.trim() || 'local-dev-owner'
const localStudentId = process.env.LOCAL_DEV_STUDENT_ID?.trim() || 'LOCAL-DEV-OWNER'

async function main() {
  if (targetDatabase !== 'hsd_dev') throw new Error(`Refusing to sanitize database ${targetDatabase || '<unknown>'}; expected hsd_dev`)
  const apply = process.argv.includes('--apply')
  const password = process.env.LOCAL_DEV_PASSWORD
  if (apply && (!password || password.length < 16)) throw new Error('LOCAL_DEV_PASSWORD must be at least 16 characters for --apply')

  const [accounts, sessions, limits, localAccount] = await Promise.all([
    prisma.account.count(),
    prisma.session.count(),
    prisma.loginRateLimit.count(),
    prisma.account.findUnique({ where: { username: localUsername }, select: { id: true, personId: true } }),
  ])
  if (!apply) {
    console.log(JSON.stringify({ database: targetDatabase, status: 'DRY_RUN', accounts, sessions, loginRateLimits: limits, localAccount: Boolean(localAccount) }, null, 2))
    return
  }

  const passwordHash = await argon2.hash(password!, { type: argon2.argon2id })
  await prisma.$transaction(async (tx) => {
    await tx.session.deleteMany()
    await tx.loginRateLimit.deleteMany()
    await tx.account.updateMany({
      data: {
        passwordHash,
        mustChangePassword: true,
        failedLoginCount: 0,
        lockedUntil: null,
        lastLoginAt: null,
        version: { increment: 1 },
      },
    })

    const person = await tx.person.upsert({
      where: { studentId: localStudentId },
      update: { name: '本地开发账号', grade: '本地开发', className: '开发环境', status: 'FORMAL_MEMBER', publicProfileEnabled: false },
      create: { studentId: localStudentId, name: '本地开发账号', grade: '本地开发', className: '开发环境', status: 'FORMAL_MEMBER' },
    })
    const existing = await tx.account.findUnique({ where: { username: localUsername }, select: { id: true, personId: true } })
    if (existing && existing.personId !== person.id) throw new Error(`Local username ${localUsername} belongs to a different person`)
    await tx.account.upsert({
      where: { username: localUsername },
      update: { personId: person.id, passwordHash, status: 'ENABLED', adminLevel: 'OWNER', adminCenterId: null, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, lastLoginAt: null, version: { increment: 1 } },
      create: { personId: person.id, username: localUsername, passwordHash, status: 'ENABLED', adminLevel: 'OWNER', mustChangePassword: false },
    })
    await tx.auditEvent.create({
      data: {
        actorType: 'SYSTEM', action: 'local.snapshot.sanitized', targetType: 'LocalDevelopment', targetId: person.id,
        before: { accounts, sessions, loginRateLimits: limits },
        after: { sessions: 0, loginRateLimits: 0, localUsername }, reason: 'Remove server credentials from local development snapshot', requestId: `local-snapshot-sanitize-${Date.now()}`,
      },
    })
  })
  console.log(JSON.stringify({ database: targetDatabase, status: 'APPLIED', sessionsRemoved: sessions, loginRateLimitsRemoved: limits, accountsReset: accounts, localUsername }, null, 2))
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
