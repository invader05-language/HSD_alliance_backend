import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { SessionService } from '../src/auth/session.service'
import {
  ACTIVATION_TARGETS,
  buildAllianceOwnerActivationPlan,
  hashActivationSnapshot,
  readActivationSnapshot,
  applyActivation,
  rollbackActivation,
  retireTestOwner,
  verifyActivation,
} from '../src/prisma/alliance-owner-activation'
import { OrganizationPositionService } from '../src/organization-positions/organization-position.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { accountFixture, personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for owner activation E2E tests')
if (!['/hsd_test', '/hsd_integration'].includes(new URL(testDatabaseUrl).pathname)) throw new Error('TEST_DATABASE_URL must target hsd_test or hsd_integration')
process.env.DATABASE_URL = testDatabaseUrl
const expectedDatabase = new URL(testDatabaseUrl).pathname.slice(1)

describe('alliance owner activation executor', () => {
  const prisma = new PrismaClient()
  let centers: Record<string, string>
  let testOwner: { id: string; personId: string }
  let targetAccounts: Record<string, { id: string; personId: string }>

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => {
    await resetDatabase(prisma)
    centers = {}
    for (const [slug, name] of [
      ['baize-development', '白泽开发中心'],
      ['new-media', '新媒体中心'],
      ['tuowei-planning', '拓维策划中心'],
      ['talent-development', '人才发展中心'],
    ]) {
      centers[slug] = (await prisma.center.create({ data: { slug, name } })).id
    }

    const ownerPerson = await prisma.person.create({ data: { ...personFixture('test-owner-000001'), name: '测试站长', status: 'FORMAL_MEMBER' } })
    const owner = await prisma.account.create({ data: { ...accountFixture(ownerPerson.id, 'test-owner'), adminLevel: 'OWNER', mustChangePassword: false } })
    testOwner = { id: owner.id, personId: ownerPerson.id }
    await prisma.session.createMany({ data: [
      { accountId: owner.id, tokenHash: 'test-owner-token-1', csrfTokenHash: 'test-owner-csrf-1', expiresAt: new Date('2040-01-01') },
      { accountId: owner.id, tokenHash: 'test-owner-token-2', csrfTokenHash: 'test-owner-csrf-2', expiresAt: new Date('2040-01-01') },
    ] })

    targetAccounts = {}
    for (const target of ACTIVATION_TARGETS) {
      const person = await prisma.person.create({ data: { ...personFixture(target.studentId), name: target.name, status: 'FORMAL_MEMBER' } })
      await prisma.centerMembership.create({ data: { personId: person.id, centerId: centers[target.centerSlug], duty: 'REGULAR', source: 'DIRECT_ENTRY' } })
      const account = await prisma.account.create({ data: { ...accountFixture(person.id, target.studentId), adminLevel: 'MEMBER', mustChangePassword: target.position === 'ALLIANCE_OWNER' } })
      targetAccounts[target.studentId] = { id: account.id, personId: person.id }
    }

    for (let index = 0; index < 6; index += 1) {
      await prisma.project.create({ data: {
        centerId: centers['baize-development'], slug: `activation-project-${index}`, createdByAccountId: owner.id, status: 'PUBLISHED',
      } })
    }
    for (let index = 0; index < 34; index += 1) {
      await prisma.upload.create({ data: {
        centerId: centers['baize-development'], createdByAccountId: owner.id, fileName: `activation-${index}.png`,
        declaredMimeType: 'image/png', declaredByteSize: 16, checksumSha256: `${String(index).padStart(2, '0')}${'a'.repeat(62)}`,
        kind: 'IMAGE', status: 'READY', objectKey: `activation/object-${index}`, storageUploadId: `activation-storage-${index}`,
        expiresAt: new Date('2040-01-01'),
      } })
    }
  })
  afterAll(async () => { await resetDatabase(prisma); await prisma.$disconnect() })

  it('requires the governed executor because the bootstrap owner cannot use the normal appointment API', async () => {
    const service = new OrganizationPositionService(prisma as PrismaService, new SessionService(prisma as PrismaService), new AuditService())
    await expect(service.appointAllianceOwner({ id: testOwner.id, requestId: 'activation-api-preflight' }, targetAccounts['202402210204'].personId, {
      expectedAccountVersion: 1,
      expectedMembershipVersion: 1,
    })).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
  })

  it('applies, verifies, repeats idempotently, and rolls back the complete nine-person activation', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')

    const applied = await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    expect(applied).toMatchObject({ ok: true, alreadyApplied: false })
    expect(await prisma.organizationPosition.count({ where: { revokedAt: null, type: 'ALLIANCE_OWNER' } })).toBe(2)
    expect(await prisma.organizationPosition.count({ where: { revokedAt: null, type: 'CENTER_MINISTER' } })).toBe(7)
    expect(await prisma.account.count({ where: { status: 'ENABLED', adminLevel: 'OWNER' } })).toBe(2)
    expect(await prisma.account.count({ where: { status: 'ENABLED', adminLevel: 'ADMIN' } })).toBe(7)
    expect(await prisma.account.count({ where: { id: { in: [targetAccounts['202402210204'].id, targetAccounts['202402210153'].id] }, mustChangePassword: true } })).toBe(2)
    expect(await prisma.centerMembership.count({ where: { duty: 'CORE', personId: { in: Object.values(targetAccounts).map(({ personId }) => personId) } } })).toBe(9)

    const verified = await verifyActivation(prisma)
    expect(verified.ok).toBe(true)
    const after = await readActivationSnapshot(prisma)
    const repeatedPlan = buildAllianceOwnerActivationPlan(after)
    expect(repeatedPlan).toMatchObject({ ok: true, alreadyApplied: true, actions: [] })
    if (!repeatedPlan.ok) throw new Error('expected idempotent plan')
    expect(await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: repeatedPlan.snapshotSha256 }))
      .toMatchObject({ ok: true, alreadyApplied: true })

    const rolledBack = await rollbackActivation(prisma)
    expect(rolledBack).toMatchObject({ ok: true, alreadyRolledBack: false })
    expect(await prisma.organizationPosition.count({ where: { revokedAt: null } })).toBe(0)
    expect(await prisma.account.count({ where: { status: 'ENABLED', adminLevel: 'OWNER' } })).toBe(1)
    expect(await prisma.account.count({ where: { status: 'ENABLED', adminLevel: 'ADMIN' } })).toBe(0)
    expect(await prisma.centerMembership.count({ where: { duty: 'CORE' } })).toBe(0)
    expect(await prisma.coreMemberRelation.count()).toBe(0)
    expect(await prisma.account.findUniqueOrThrow({ where: { id: testOwner.id } })).toMatchObject({ status: 'ENABLED', adminLevel: 'OWNER' })

    const reappliedBefore = await readActivationSnapshot(prisma)
    const reappliedPlan = buildAllianceOwnerActivationPlan(reappliedBefore)
    expect(reappliedPlan.ok).toBe(true)
    if (!reappliedPlan.ok) throw new Error('expected a valid re-activation plan')
    await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: reappliedPlan.snapshotSha256 })
    expect((await verifyActivation(prisma)).ok).toBe(true)
  })

  it('serializes concurrent apply attempts so only one transaction can mutate the batch', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')
    const results = await Promise.allSettled([
      applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 }),
      applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(await prisma.auditEvent.count({ where: { action: 'governance.alliance-owner.activation-applied', targetId: 'alliance-owner-activation-20260815-v1' } })).toBe(1)
  })

  it('rejects stale snapshot apply and refuses rollback after a post-activation account change', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')
    await prisma.account.update({ where: { id: targetAccounts['202402210204'].id }, data: { version: { increment: 1 } } })
    await expect(applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 }))
      .rejects.toMatchObject({ code: 'SNAPSHOT_CONFLICT' })
    expect(await prisma.organizationPosition.count({ where: { revokedAt: null } })).toBe(0)

    const fresh = await readActivationSnapshot(prisma)
    const freshPlan = buildAllianceOwnerActivationPlan(fresh)
    expect(freshPlan.ok).toBe(true)
    if (!freshPlan.ok) throw new Error('expected valid fresh activation plan')
    await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: freshPlan.snapshotSha256 })
    await prisma.account.update({ where: { id: targetAccounts['202402210204'].id }, data: { adminLevel: 'MEMBER', version: { increment: 1 } } })
    await expect(rollbackActivation(prisma)).rejects.toMatchObject({ code: 'ROLLBACK_STATE_CHANGED' })
    expect(await prisma.organizationPosition.count({ where: { revokedAt: null } })).toBe(9)
  })

  it('transfers bootstrap-owned content and batch positions before deleting test-owner, then is idempotent', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')

    await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    expect((await verifyActivation(prisma)).ok).toBe(true)
    const appliedSnapshot = await readActivationSnapshot(prisma)
    const appliedPlan = buildAllianceOwnerActivationPlan(appliedSnapshot)
    expect(appliedPlan).toMatchObject({ ok: true, alreadyApplied: true })
    if (!appliedPlan.ok) throw new Error('expected applied activation plan')
    const repeatedAppliedSnapshot = await readActivationSnapshot(prisma)
    expect(hashActivationSnapshot(repeatedAppliedSnapshot)).toBe(appliedPlan.snapshotSha256)
    const transactionSnapshot = await prisma.$transaction(async (tx) => readActivationSnapshot(tx))
    expect(transactionSnapshot).toEqual(appliedSnapshot)

    const allianceOwnerAccountId = targetAccounts['202402210204'].id
    await expect(retireTestOwner(prisma, { expectedDatabase } as any)).rejects.toMatchObject({ code: 'SNAPSHOT_REQUIRED' })
    expect(await prisma.account.findUnique({ where: { id: testOwner.id } })).not.toBeNull()
    const retired = await retireTestOwner(prisma, {
      expectedDatabase,
      expectedSnapshotSha256: appliedPlan.snapshotSha256,
    })
    expect(retired).toMatchObject({
      ok: true,
      alreadyRetired: false,
      transferredUploadCount: 34,
      transferredProjectCount: 6,
      transferredPositionCount: 9,
    })
    expect(await prisma.account.findUnique({ where: { id: testOwner.id } })).toBeNull()
    expect(await prisma.person.findUnique({ where: { id: testOwner.personId } })).toBeNull()
    expect(await prisma.upload.count({ where: { createdByAccountId: allianceOwnerAccountId } })).toBe(34)
    expect(await prisma.project.count({ where: { createdByAccountId: allianceOwnerAccountId } })).toBe(6)
    expect(await prisma.organizationPosition.count({ where: { appointedByAccountId: allianceOwnerAccountId } })).toBe(9)

    const repeated = await retireTestOwner(prisma, {
      expectedDatabase,
      expectedSnapshotSha256: appliedPlan.snapshotSha256,
    })
    expect(repeated).toMatchObject({ ok: true, alreadyRetired: true })
  })

  it('fails closed when test-owner has an unexpected account foreign-key reference', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')
    await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    expect((await verifyActivation(prisma)).ok).toBe(true)
    await prisma.activity.create({ data: { centerId: centers['baize-development'], slug: 'activation-unexpected-account-reference', createdByAccountId: testOwner.id } })
    const appliedSnapshot = await readActivationSnapshot(prisma)
    const appliedPlan = buildAllianceOwnerActivationPlan(appliedSnapshot)
    expect(appliedPlan.ok).toBe(true)
    if (!appliedPlan.ok) throw new Error('expected applied activation plan')

    await expect(retireTestOwner(prisma, { expectedDatabase, expectedSnapshotSha256: appliedPlan.snapshotSha256 }))
      .rejects.toMatchObject({ code: 'TEST_OWNER_ACCOUNT_REFERENCES_UNEXPECTED' })
    expect(await prisma.account.findUnique({ where: { id: testOwner.id } })).not.toBeNull()
    expect(await prisma.upload.count({ where: { createdByAccountId: testOwner.id } })).toBe(34)
    expect(await prisma.project.count({ where: { createdByAccountId: testOwner.id } })).toBe(6)
    expect(await prisma.organizationPosition.count({ where: { appointedByAccountId: testOwner.id } })).toBe(9)
  })

  it('fails closed when test-owner person has an unexpected person foreign-key reference', async () => {
    const before = await readActivationSnapshot(prisma)
    const plan = buildAllianceOwnerActivationPlan(before)
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid activation plan')
    await applyActivation(prisma, { expectedDatabase, expectedSnapshotSha256: plan.snapshotSha256 })
    expect((await verifyActivation(prisma)).ok).toBe(true)
    await prisma.centerMembership.create({ data: { personId: testOwner.personId, centerId: centers['baize-development'], duty: 'REGULAR', source: 'DIRECT_ENTRY' } })
    const appliedSnapshot = await readActivationSnapshot(prisma)
    const appliedPlan = buildAllianceOwnerActivationPlan(appliedSnapshot)
    expect(appliedPlan.ok).toBe(true)
    if (!appliedPlan.ok) throw new Error('expected applied activation plan')

    await expect(retireTestOwner(prisma, { expectedDatabase, expectedSnapshotSha256: appliedPlan.snapshotSha256 }))
      .rejects.toMatchObject({ code: 'TEST_OWNER_PERSON_REFERENCES_UNEXPECTED' })
    expect(await prisma.account.findUnique({ where: { id: testOwner.id } })).not.toBeNull()
    expect(await prisma.person.findUnique({ where: { id: testOwner.personId } })).not.toBeNull()
    expect(await prisma.upload.count({ where: { createdByAccountId: testOwner.id } })).toBe(34)
  })
})
