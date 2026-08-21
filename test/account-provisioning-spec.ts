import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { PasswordService } from '../src/auth/password.service'
import { MembersService } from '../src/members/members.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { resetDatabase, seedOwnerActor } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for account provisioning integration tests')
}

if (new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

process.env.DATABASE_URL = testDatabaseUrl

const input = (studentId: string, identity: 'preparatory' | 'formal-member' = 'preparatory') => ({
  name: '陈同学',
  studentId,
  grade: '2026',
  className: '软件工程 1 班',
  identity,
})

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((complete) => { resolve = complete })
  return { promise, resolve }
}

describe('managed account provisioning', () => {
  const prisma = new PrismaClient()
  const passwordService = new PasswordService()
  const service = new MembersService(prisma as PrismaService, passwordService, new AuditService())

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => prisma.$disconnect())

  it('creates a preparatory person and forced-change login account atomically', async () => {
    const actor = await seedOwnerActor(prisma)
    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-1' }, input('2026012042'))

    expect(result).toEqual({
      personId: expect.any(String), accountId: expect.any(String), username: '2026012042', mustChangePassword: true,
    })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: result.personId } })).toMatchObject({
      studentId: '2026012042', status: 'PREPARATORY',
    })
    expect(await prisma.centerMembership.findUnique({ where: { personId: result.personId } })).toBeNull()
  })

  it('stores only an Argon2 hash for the fixed initial password', async () => {
    const actor = await seedOwnerActor(prisma)
    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-2' }, input('2026012043'))
    const account = await prisma.account.findUniqueOrThrow({ where: { id: result.accountId } })

    expect(account.passwordHash).not.toBe('hsd1314')
    await expect(passwordService.verify(account.passwordHash, 'hsd1314')).resolves.toBe(true)
    await expect(passwordService.verify(account.passwordHash, 'wrong-password')).resolves.toBe(false)
  })

  it('creates a current membership for a formal member', async () => {
    const actor = await seedOwnerActor(prisma)
    const center = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体中心' } })
    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-3' }, {
      ...input('2026012044', 'formal-member'), centerId: center.id,
    })

    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: result.personId } }))
      .toMatchObject({ centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY', endedAt: null })
  })

  it('creates a core relation when a formal member is provisioned as core', async () => {
    const actor = await seedOwnerActor(prisma)
    const center = await prisma.center.create({ data: { slug: 'tuowei-planning', name: '拓维策划中心' } })
    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-4' }, {
      ...input('2026012045', 'formal-member'), centerId: center.id, duty: 'CORE',
    })

    expect(await prisma.coreMemberRelation.findUniqueOrThrow({ where: { personId: result.personId } }))
      .toMatchObject({ createdByAccountId: actor.id })
  })

  it('translates duplicate IDs and rolls back all records from the duplicate attempt', async () => {
    const actor = await seedOwnerActor(prisma)
    await service.createManagedMember({ id: actor.id, requestId: 'request-5a' }, input('2026012046'))

    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-5b' }, input('2026012046')))
      .rejects.toMatchObject({ code: 'ACCOUNT_ALREADY_EXISTS' })
    expect(await prisma.person.count({ where: { studentId: '2026012046' } })).toBe(1)
    expect(await prisma.auditEvent.count({ where: { action: 'account.provisioned' } })).toBe(1)
  })

  it('rejects missing, nonexistent, and inactive centers for formal members', async () => {
    const actor = await seedOwnerActor(prisma)
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-6a' }, input('2026012047', 'formal-member')))
      .rejects.toMatchObject({ code: 'CENTER_REQUIRED' })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-6b' }, {
      ...input('2026012048', 'formal-member'), centerId: '00000000-0000-0000-0000-000000000001',
    })).rejects.toMatchObject({ code: 'CENTER_NOT_FOUND' })
    const inactive = await prisma.center.create({ data: { slug: 'inactive', name: '停用中心', active: false } })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-6c' }, {
      ...input('2026012049', 'formal-member'), centerId: inactive.id,
    })).rejects.toMatchObject({ code: 'CENTER_INACTIVE' })
  })

  it('only accepts a valid direction for a formal Baize member', async () => {
    const actor = await seedOwnerActor(prisma)
    const media = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体中心' } })
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: '白泽开发中心' } })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-7a' }, {
      ...input('2026012050', 'formal-member'), centerId: media.id, baizeDirection: 'HARMONYOS_DEVELOPMENT',
    })).rejects.toMatchObject({ code: 'BAIZE_DIRECTION_NOT_ALLOWED' })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-7b' }, {
      ...input('2026012051', 'formal-member'), centerId: baize.id,
    })).rejects.toMatchObject({ code: 'BAIZE_DIRECTION_REQUIRED' })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-7c' }, {
      ...input('2026012052', 'formal-member'), centerId: baize.id, baizeDirection: '未知方向',
    })).rejects.toMatchObject({ code: 'BAIZE_DIRECTION_INVALID' })
  })

  it.each([
    'HARMONYOS_DEVELOPMENT',
    'BACKEND_ARCHITECTURE',
    'AIGC_LARGE_MODEL',
    'UI_UX_DESIGN',
    'EMBEDDED_DEVELOPMENT',
  ])('creates a formal Baize member with the exact legal direction %s', async (baizeDirection) => {
    const actor = await seedOwnerActor(prisma)
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: '白泽开发中心' } })
    const result = await service.createManagedMember({ id: actor.id, requestId: `request-direction-${baizeDirection}` }, {
      ...input(`202602${String(['HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT'].indexOf(baizeDirection) + 1).padStart(2, '0')}`, 'formal-member'),
      centerId: baize.id,
      baizeDirection,
    })

    expect(await prisma.person.findUniqueOrThrow({ where: { id: result.personId } }))
      .toMatchObject({ status: 'FORMAL_MEMBER', baizeDirection })
  })

  it('rejects retired Baize slug and normalizes blank optional directions to absent', async () => {
    const actor = await seedOwnerActor(prisma)
    const legacyBaize = await prisma.center.create({ data: { slug: 'baize', name: '旧白泽中心' } })
    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-legacy-baize' }, {
      ...input('2026012054', 'formal-member'), centerId: legacyBaize.id, baizeDirection: 'HARMONYOS_DEVELOPMENT',
    })).rejects.toMatchObject({ code: 'BAIZE_DIRECTION_NOT_ALLOWED' })

    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-blank-direction' }, {
      ...input('2026012055'), baizeDirection: '   ',
    })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: result.personId } }))
      .toMatchObject({ baizeDirection: null })
  })

  it('rolls back a person created before an account username collision', async () => {
    const actor = await seedOwnerActor(prisma)
    const existingPerson = await prisma.person.create({
      data: {
        name: '陈同学', studentId: '2026012056', grade: '2026', className: '软件工程 1 班', status: 'PREPARATORY',
      },
    })
    await prisma.account.create({
      data: { personId: existingPerson.id, username: '2026012057', passwordHash: 'pre-existing-hash' },
    })

    await expect(service.createManagedMember({ id: actor.id, requestId: 'request-username-collision' }, input('2026012057')))
      .rejects.toMatchObject({ code: 'ACCOUNT_ALREADY_EXISTS' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012057' } })).toBeNull()
    expect(await prisma.account.count({ where: { username: '2026012057' } })).toBe(1)
    expect(await prisma.centerMembership.count({ where: { personId: existingPerson.id } })).toBe(0)
    expect(await prisma.coreMemberRelation.count({ where: { personId: existingPerson.id } })).toBe(0)
    expect(await prisma.auditEvent.count({ where: { action: 'account.provisioned' } })).toBe(0)
  })

  it('requires a nonempty request ID for an account actor audit event', async () => {
    const actor = await seedOwnerActor(prisma)
    await expect(service.createManagedMember({ id: actor.id }, input('2026012058')))
      .rejects.toMatchObject({ code: 'REQUEST_ID_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012058' } })).toBeNull()
  })

  it('returns a stable temporary-unavailable error after transaction admission stays saturated', async () => {
    let transactionAttempts = 0
    const saturatedPrisma = {
      $transaction: async () => {
        transactionAttempts += 1
        throw { code: 'P2028', meta: { error: 'Unable to start a transaction in the given time.' } }
      },
    }
    const saturatedService = new MembersService(
      saturatedPrisma as unknown as PrismaService,
      passwordService,
      new AuditService(),
    )

    await expect(saturatedService.createManagedMember(
      { id: 'actor-id', requestId: 'saturated-provisioning' },
      input('2026012058'),
    )).rejects.toMatchObject({ code: 'MEMBER_PROVISIONING_BUSY', status: 503 })
    expect(transactionAttempts).toBe(3)
  })

  it('rejects an admin snapshot whose live account is not an owner', async () => {
    const actor = await seedOwnerActor(prisma)
    await prisma.account.update({
      where: { id: actor.id },
      data: { adminLevel: 'ADMIN', adminCenterId: null, status: 'ENABLED' },
    })
    await prisma.account.update({ where: { id: actor.id }, data: { adminLevel: 'MEMBER' } })

    await expect(service.createManagedMemberAsAdmin(
      { id: actor.id, adminLevel: 'ADMIN', adminCenterId: null, requestId: 'stale-admin-level' },
      input('2026012059'),
    )).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012059' } })).toBeNull()
  })

  it('serializes provisioning behind a concurrent actor disable so the stale request cannot commit', async () => {
    const actor = await seedOwnerActor(prisma)
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    await prisma.account.update({
      where: { id: actor.id },
      data: { adminLevel: 'ADMIN', adminCenterId: center.id, status: 'ENABLED' },
    })
    const actorLocked = deferred()
    const releaseDisable = deferred()
    const disable = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${actor.id}::uuid FOR UPDATE`
      await tx.account.update({ where: { id: actor.id }, data: { status: 'DISABLED' } })
      actorLocked.resolve()
      await releaseDisable.promise
    })
    await actorLocked.promise

    const provisioning = service.createManagedMemberAsAdmin(
      { id: actor.id, adminLevel: 'ADMIN', adminCenterId: center.id, requestId: 'concurrent-admin-disable' },
      { ...input('2026012060', 'formal-member'), centerId: center.id },
    )

    try {
      const settledBeforeDisableReleased = await Promise.race([
        provisioning.then(() => true, () => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100)),
      ])
      expect(settledBeforeDisableReleased).toBe(false)
    } finally {
      releaseDisable.resolve()
      await disable
    }

    await expect(provisioning).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012060' } })).toBeNull()
  })

  it('rejects a center-admin live actor even when the request snapshot carries a different center', async () => {
    const actor = await seedOwnerActor(prisma)
    const requestCenter = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const liveCenter = await prisma.center.create({ data: { slug: 'planning', name: 'Planning' } })
    await prisma.account.update({
      where: { id: actor.id },
      data: { adminLevel: 'ADMIN', adminCenterId: liveCenter.id, status: 'ENABLED' },
    })

    await expect(service.createManagedMemberAsAdmin(
      { id: actor.id, adminLevel: 'ADMIN', adminCenterId: requestCenter.id, requestId: 'stale-admin-center' },
      { ...input('2026012061', 'formal-member'), centerId: requestCenter.id },
    )).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012061' } })).toBeNull()
  })

  it('rejects a stale OWNER snapshot when the live actor has been reduced to center ADMIN', async () => {
    const actor = await seedOwnerActor(prisma)
    const center = await prisma.center.create({ data: { slug: 'owner-snapshot-center', name: 'Owner Snapshot Center' } })
    await prisma.account.update({
      where: { id: actor.id },
      data: { adminLevel: 'ADMIN', adminCenterId: center.id, status: 'ENABLED' },
    })

    await expect(service.createManagedMemberAsAdmin(
      { id: actor.id, adminLevel: 'OWNER', adminCenterId: null, requestId: 'stale-owner-snapshot' },
      { ...input('2026012062', 'formal-member'), centerId: center.id },
    )).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026012062' } })).toBeNull()
  })

  it('commits an audit snapshot without the initial password or its hash', async () => {
    const actor = await seedOwnerActor(prisma)
    const result = await service.createManagedMember({ id: actor.id, requestId: 'request-8' }, input('2026012053'))
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { targetId: result.personId } })
    const serialized = JSON.stringify(event)

    expect(event).toMatchObject({ actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'account.provisioned', targetType: 'person', requestId: 'request-8' })
    expect(serialized).not.toContain('hsd1314')
    expect(serialized).not.toContain('$argon2')
  })
})
