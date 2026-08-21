import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CORE_MEMBER_ROSTER_BATCH_KEY,
  CORE_MEMBER_ROSTER_TARGETS,
  applyCoreMemberRoster,
  buildCoreMemberRosterPlan,
  readCoreMemberRosterSnapshot,
  rollbackCoreMemberRoster,
  verifyCoreMemberRoster,
} from '../src/prisma/core-member-roster-sync'
import { accountFixture, personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for core member roster E2E tests')
if (!['/hsd_test', '/hsd_integration'].includes(new URL(testDatabaseUrl).pathname)) throw new Error('TEST_DATABASE_URL must target hsd_test or hsd_integration')
process.env.DATABASE_URL = testDatabaseUrl
const expectedDatabase = new URL(testDatabaseUrl).pathname.slice(1)

describe('core member roster sync executor', () => {
  const prisma = new PrismaClient()
  const centers: Record<string, string> = {}
  const people: Record<string, string> = {}

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => {
    await resetDatabase(prisma)
    for (const [slug, name] of [
      ['baize-development', '白泽开发中心'],
      ['new-media', '新媒体中心'],
      ['tuowei-planning', '拓维策划中心'],
      ['talent-development', '人才发展中心'],
    ]) centers[slug] = (await prisma.center.create({ data: { slug, name } })).id

    for (const target of CORE_MEMBER_ROSTER_TARGETS) {
      const person = await prisma.person.create({ data: { ...personFixture(target.studentId), name: target.name, status: 'FORMAL_MEMBER' } })
      people[target.studentId] = person.id
      await prisma.centerMembership.create({ data: { personId: person.id, centerId: centers[target.centerSlug], source: 'DIRECT_ENTRY' } })
      await prisma.publicMemberProjection.create({ data: {
        personId: person.id,
        membershipId: (await prisma.centerMembership.findUniqueOrThrow({ where: { personId: person.id } })).id,
        centerId: centers[target.centerSlug],
        publishedAt: new Date(),
      } })
      await prisma.account.create({ data: { ...accountFixture(person.id, target.studentId), adminLevel: 'MEMBER', status: 'ENABLED' } })
    }
  })
  afterAll(async () => { await resetDatabase(prisma); await prisma.$disconnect() })

  it('applies the fixed roster atomically, verifies it, and repeats as a no-op', async () => {
    const before = await readCoreMemberRosterSnapshot(prisma)
    const plan = buildCoreMemberRosterPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid plan')

    const applied = await applyCoreMemberRoster(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    expect(applied).toMatchObject({ ok: true, alreadyApplied: false, changedCount: 18 })
    expect(await verifyCoreMemberRoster(prisma)).toMatchObject({ ok: true, total: 18 })
    expect(await prisma.centerMembership.count({ where: { duty: 'CORE' } })).toBe(18)
    expect(await prisma.coreMemberRelation.count({ where: { retiredAt: null } })).toBe(18)
    expect(await prisma.person.count({ where: { publicProfileEnabled: true } })).toBe(18)
    expect(await prisma.auditEvent.count({ where: { action: 'governance.core-member-roster.sync-applied', targetId: CORE_MEMBER_ROSTER_BATCH_KEY } })).toBe(1)

    const repeatedSnapshot = await readCoreMemberRosterSnapshot(prisma)
    const repeatedPlan = buildCoreMemberRosterPlan(repeatedSnapshot)
    expect(repeatedPlan).toMatchObject({ ok: true, alreadyApplied: true, actions: [] })
    if (!repeatedPlan.ok) throw new Error('expected no-op plan')
    expect(await applyCoreMemberRoster(prisma, { expectedDatabase, expectedSnapshotSha256: repeatedPlan.snapshotSha256 }))
      .toMatchObject({ ok: true, alreadyApplied: true, changedCount: 0 })
    expect(await prisma.auditEvent.count({ where: { action: 'governance.core-member-roster.sync-applied', targetId: CORE_MEMBER_ROSTER_BATCH_KEY } })).toBe(1)
  })

  it('rejects a stale snapshot before writing', async () => {
    const before = await readCoreMemberRosterSnapshot(prisma)
    const plan = buildCoreMemberRosterPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid plan')
    await prisma.person.update({ where: { id: people[CORE_MEMBER_ROSTER_TARGETS[0].studentId] }, data: { version: { increment: 1 } } })
    await expect(applyCoreMemberRoster(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 }))
      .rejects.toMatchObject({ code: 'SNAPSHOT_CONFLICT' })
    expect(await prisma.centerMembership.count({ where: { duty: 'CORE' } })).toBe(0)
    expect(await prisma.auditEvent.count({ where: { targetId: CORE_MEMBER_ROSTER_BATCH_KEY } })).toBe(0)
  })

  it('rolls back only the applied batch and refuses after an unrelated change', async () => {
    const before = await readCoreMemberRosterSnapshot(prisma)
    const plan = buildCoreMemberRosterPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid plan')
    await applyCoreMemberRoster(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    await prisma.person.update({ where: { id: people[CORE_MEMBER_ROSTER_TARGETS[0].studentId] }, data: { version: { increment: 1 } } })
    await expect(rollbackCoreMemberRoster(prisma, { expectedDatabase })).rejects.toMatchObject({ code: 'ROLLBACK_STATE_CHANGED' })
    expect(await prisma.centerMembership.count({ where: { duty: 'CORE' } })).toBe(18)
  })
})
