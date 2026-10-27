import { PrismaClient } from '@prisma/client'
import { PasswordService } from '../src/auth/password.service'

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl || new URL(databaseUrl).hostname !== '127.0.0.1' || new URL(databaseUrl).pathname !== '/hsd_test') {
  throw new Error('Interview reschedule E2E seed requires a disposable loopback hsd_test database')
}

const memberPassword = process.env.HSD_E2E_MEMBER_PASSWORD
const ownerPassword = process.env.HSD_E2E_OWNER_PASSWORD
if (!memberPassword || !ownerPassword) throw new Error('Synthetic E2E passwords must be provided through environment variables')

const prisma = new PrismaClient()

async function main() {
  if (await prisma.account.count() || await prisma.recruitmentBatch.count()) {
    throw new Error('Refusing to seed E2E fixtures into a database that is not empty')
  }

  const passwords = new PasswordService()
  const now = new Date()
  const member = await prisma.person.create({ data: {
    studentId: 'e2e-interview-member-20261008',
    name: 'E2E 改期同学',
    grade: '2026',
    className: '隔离测试班',
    status: 'PREPARATORY',
  } })
  const memberAccount = await prisma.account.create({ data: {
    personId: member.id,
    username: 'e2e-interview-member',
    passwordHash: await passwords.hash(memberPassword),
    adminLevel: 'MEMBER',
    mustChangePassword: false,
  } })
  const ownerPerson = await prisma.person.create({ data: {
    studentId: 'e2e-interview-owner-20261008',
    name: 'E2E 招新负责人',
    grade: '2026',
    className: '隔离测试班',
    status: 'FORMAL_MEMBER',
  } })
  await prisma.account.create({ data: {
    personId: ownerPerson.id,
    username: 'e2e-interview-owner',
    passwordHash: await passwords.hash(ownerPassword),
    adminLevel: 'OWNER',
    mustChangePassword: false,
  } })

  const center = await prisma.center.create({ data: { slug: 'e2e-interview-center', name: 'E2E 改期隔离中心' } })
  const batch = await prisma.recruitmentBatch.create({ data: {
    id: '40000000-0000-4000-8000-000000000001',
    name: 'E2E 已关闭待重选批次',
    startAt: new Date(now.getTime() - 2 * 86400000),
    endAt: new Date(now.getTime() - 86400000),
    lifecycleStatus: 'CLOSED',
    manualOverride: 'FORCE_CLOSED',
    publishedAt: new Date(now.getTime() - 3 * 86400000),
    actualOpenedAt: new Date(now.getTime() - 2 * 86400000),
    closedAt: new Date(now.getTime() - 86400000),
    openCenters: { create: { centerId: center.id } },
  } })

  const slots = await Promise.all([1, 2, 3].map((day) => prisma.recruitmentInterviewSlot.create({ data: {
    batchId: batch.id,
    startAt: new Date(now.getTime() + day * 86400000),
    endAt: new Date(now.getTime() + day * 86400000 + 30 * 60000),
    capacity: 1,
  } })))
  const application = await prisma.recruitmentApplication.create({ data: {
    id: '40000000-0000-4000-8000-000000000002',
    batchId: batch.id,
    personId: member.id,
    contact: 'e2e@example.test',
    acceptsAdjustment: true,
    status: 'SUBMITTED',
    version: 3,
    batchNameSnapshot: batch.name,
    batchVersionAtSubmission: batch.version,
    applicantProfileSnapshot: {
      name: member.name,
      studentId: member.studentId,
      grade: member.grade,
      className: member.className,
      contact: 'e2e@example.test',
    },
    centerConfigurationSnapshot: [{ centerId: center.id, slug: center.slug, name: center.name, availableAtSubmission: true }],
    preferences: { create: [{ rank: 'FIRST', centerId: center.id, centerSnapshot: { centerId: center.id, slug: center.slug, name: center.name } }] },
  } })
  await prisma.recruitmentInterviewSelection.create({ data: {
    applicationId: application.id,
    slotId: slots[0]!.id,
    status: 'RESELECTION_REQUIRED',
    slotVersionAtSelection: slots[0]!.version,
    startAtSnapshot: slots[0]!.startAt,
    endAtSnapshot: slots[0]!.endAt,
    timezoneSnapshot: 'Asia/Shanghai',
    invalidatedAt: now,
    invalidationReason: 'INTERVIEW_SLOT_CHANGED',
    version: 2,
  } })

  console.info(JSON.stringify({ batchId: batch.id, applicationId: application.id, memberAccount: memberAccount.username }))
}

main().finally(async () => { await prisma.$disconnect() }).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Synthetic E2E seed failed')
  process.exitCode = 1
})
