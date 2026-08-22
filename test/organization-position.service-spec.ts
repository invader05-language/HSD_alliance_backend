import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { SessionService } from '../src/auth/session.service'
import { OrganizationPositionService } from '../src/organization-positions/organization-position.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { accountFixture, personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for organization position service tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl

const request = (id: string, requestId = `position-${id}`) => ({ id, requestId })

describe('organization position domain service', () => {
  const prisma = new PrismaClient()
  const sessions = new SessionService(prisma as PrismaService)
  const service = new OrganizationPositionService(prisma as PrismaService, sessions, new AuditService())
  let sequence = 0

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => {
    await prisma.organizationPosition.deleteMany()
    await resetDatabase(prisma)
    sequence = 0
  })
  afterAll(async () => {
    await prisma.organizationPosition.deleteMany()
    await resetDatabase(prisma)
    await prisma.$disconnect()
  })

  async function formalMember(options: {
    adminLevel?: 'MEMBER' | 'ADMIN' | 'OWNER'
    centerId?: string
    duty?: 'REGULAR' | 'CORE'
    enabled?: boolean
    position?: 'ALLIANCE_OWNER' | 'CENTER_MINISTER' | 'PROJECT_LEAD'
    projectId?: string
  } = {}) {
    sequence += 1
    const centerId = options.centerId ?? (await prisma.center.create({
      data: { slug: `center-${sequence}`, name: `Center ${sequence}` },
    })).id
    const person = await prisma.person.create({
      data: { ...personFixture(`position-student-${sequence}`), status: 'FORMAL_MEMBER' },
    })
    const membership = await prisma.centerMembership.create({
      data: { personId: person.id, centerId, duty: options.duty ?? 'CORE', source: 'DIRECT_ENTRY' },
    })
    const account = await prisma.account.create({
      data: {
        ...accountFixture(person.id, `position-account-${sequence}`),
        status: options.enabled === false ? 'DISABLED' : 'ENABLED',
        adminLevel: options.adminLevel ?? 'MEMBER',
        adminCenterId: options.adminLevel === 'ADMIN' ? centerId : null,
        mustChangePassword: false,
      },
    })
    const position = options.position ? await prisma.organizationPosition.create({
      data: {
        personId: person.id,
        type: options.position,
        centerId: options.position === 'CENTER_MINISTER' ? centerId : null,
        projectId: options.position === 'PROJECT_LEAD' ? options.projectId ?? null : null,
        appointedByAccountId: account.id,
      },
    }) : null
    return { person, membership, account, centerId, position }
  }

  async function owner() {
    return formalMember({ adminLevel: 'OWNER', duty: 'CORE', position: 'ALLIANCE_OWNER' })
  }

  async function activeSession(accountId: string) {
    return prisma.session.create({
      data: {
        accountId,
        tokenHash: `token-${sequence}-${Math.random()}`,
        csrfTokenHash: `csrf-${sequence}-${Math.random()}`,
        expiresAt: new Date(Date.now() + 60_000),
      },
    })
  }

  it('rejects an administrator whose live account is not OWNER before any mutation or audit', async () => {
    const admin = await formalMember({ adminLevel: 'ADMIN' })
    const target = await formalMember({ duty: 'REGULAR' })

    const project = await prisma.project.create({ data: { centerId: target.centerId, slug: 'admin-project', createdByAccountId: target.account.id } })
    await expect(service.grantProjectLead(request(admin.account.id), project.id, target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: target.membership.version,
    })).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED', status: 403 })

    expect(await prisma.organizationPosition.count({ where: { personId: target.person.id } })).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('rejects a stale projected OWNER that has no active alliance-owner position', async () => {
    const staleOwner = await formalMember({ adminLevel: 'OWNER', duty: 'CORE' })
    const target = await formalMember({ duty: 'REGULAR' })

    const project = await prisma.project.create({ data: { centerId: target.centerId, slug: 'stale-owner-project', createdByAccountId: staleOwner.account.id } })
    await expect(service.grantProjectLead(request(staleOwner.account.id), project.id, target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: target.membership.version,
    })).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED', status: 403 })

    expect(await prisma.organizationPosition.count({ where: { personId: target.person.id } })).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('appoints at most two eligible alliance owners, rejects duplicates, and changes projection atomically', async () => {
    const actor = await owner()
    const candidate = await formalMember({ duty: 'REGULAR' })
    await activeSession(candidate.account.id)

    const appointed = await service.appointAllianceOwner(request(actor.account.id), candidate.person.id, {
      expectedAccountVersion: candidate.account.version,
      expectedMembershipVersion: candidate.membership.version,
    })

    expect(appointed).toMatchObject({ type: 'ALLIANCE_OWNER', centerId: null, projectId: null, version: 1 })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: candidate.person.id } }))
      .toMatchObject({ duty: 'CORE', version: 2 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: candidate.account.id } }))
      .toMatchObject({ adminLevel: 'OWNER', adminCenterId: null, version: 2 })
    expect(await prisma.session.count({ where: { accountId: candidate.account.id, revokedAt: null } })).toBe(0)
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { targetId: candidate.person.id, action: 'organization.position.alliance-owner.appointed' } }))
      .toMatchObject({
        action: 'organization.position.alliance-owner.appointed',
        requestId: `position-${actor.account.id}`,
        before: {
          position: null,
          permissionProjection: {
            accountId: candidate.account.id,
            personId: candidate.person.id,
            adminLevel: 'MEMBER',
            adminCenterId: null,
            version: 1,
          },
        },
        after: {
          position: { personId: candidate.person.id, type: 'ALLIANCE_OWNER', version: 1 },
          permissionProjection: {
            accountId: candidate.account.id,
            personId: candidate.person.id,
            adminLevel: 'OWNER',
            adminCenterId: null,
            version: 2,
          },
        },
      })

    await expect(service.appointAllianceOwner(request(actor.account.id), candidate.person.id, {
      expectedAccountVersion: 2,
      expectedMembershipVersion: 2,
    })).rejects.toMatchObject({ code: 'POSITION_ALREADY_ACTIVE' })

    const third = await formalMember({ duty: 'CORE' })
    await expect(service.appointAllianceOwner(request(actor.account.id), third.person.id, {
      expectedAccountVersion: third.account.version,
      expectedMembershipVersion: third.membership.version,
    })).rejects.toMatchObject({ code: 'ALLIANCE_OWNER_LIMIT_REACHED' })
  })

  it.each([
    { mutation: 'inactive membership', prepare: async (target: Awaited<ReturnType<typeof formalMember>>) => prisma.centerMembership.update({ where: { id: target.membership.id }, data: { endedAt: new Date() } }), code: 'ACTIVE_FORMAL_MEMBERSHIP_REQUIRED' },
    { mutation: 'disabled account', prepare: async (target: Awaited<ReturnType<typeof formalMember>>) => prisma.account.update({ where: { id: target.account.id }, data: { status: 'DISABLED' } }), code: 'ENABLED_ACCOUNT_REQUIRED' },
  ])('rejects an ineligible alliance-owner candidate with $mutation', async ({ prepare, code }) => {
    const actor = await owner()
    const target = await formalMember({ duty: 'REGULAR' })
    await prepare(target)

    await expect(service.appointAllianceOwner(request(actor.account.id), target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: target.membership.version,
    })).rejects.toMatchObject({ code })
  })

  it('appoints a current-center core minister while preserving global OWNER precedence', async () => {
    const actor = await owner()
    const target = await formalMember({ duty: 'REGULAR' })

    const appointed = await service.appointCenterMinister(request(actor.account.id), target.centerId, target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: target.membership.version,
    })
    expect(appointed).toMatchObject({ type: 'CENTER_MINISTER', centerId: target.centerId })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: target.person.id } }))
      .toMatchObject({ duty: 'CORE', version: 2 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.account.id } }))
      .toMatchObject({ adminLevel: 'ADMIN', adminCenterId: target.centerId })

    await prisma.organizationPosition.create({
      data: { personId: target.person.id, type: 'ALLIANCE_OWNER', appointedByAccountId: actor.account.id },
    })
    await prisma.account.update({ where: { id: target.account.id }, data: { adminLevel: 'MEMBER', adminCenterId: null } })
    await prisma.$transaction((tx) => service.syncPermissionProjection(tx, target.person.id))
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.account.id } }))
      .toMatchObject({ adminLevel: 'OWNER', adminCenterId: null })

    const otherCenter = await prisma.center.create({ data: { slug: 'other-center', name: 'Other center' } })
    const outsider = await formalMember({ duty: 'CORE' })
    await expect(service.appointCenterMinister(request(actor.account.id), otherCenter.id, outsider.person.id, {
      expectedAccountVersion: outsider.account.version,
      expectedMembershipVersion: outsider.membership.version,
    })).rejects.toMatchObject({ code: 'MINISTER_CENTER_MISMATCH' })
  })

  it('rejects owner self-revocation', async () => {
    const actor = await owner()

    await expect(service.revokeAllianceOwner(request(actor.account.id), actor.person.id, {
      expectedPositionVersion: actor.position!.version,
    })).rejects.toMatchObject({ code: 'OWNER_SELF_REVOCATION_FORBIDDEN' })
    expect(await prisma.organizationPosition.findUniqueOrThrow({ where: { id: actor.position!.id } }))
      .toMatchObject({ revokedAt: null })
  })

  it('rejects standalone removal of the last minister and hands over atomically', async () => {
    const actor = await owner()
    const outgoing = await formalMember({ adminLevel: 'ADMIN', duty: 'CORE', position: 'CENTER_MINISTER' })
    const incoming = await formalMember({ centerId: outgoing.centerId, duty: 'CORE' })

    await expect(service.revokeCenterMinister(request(actor.account.id), outgoing.centerId, outgoing.person.id, {
      expectedPositionVersion: outgoing.position!.version,
    })).rejects.toMatchObject({ code: 'LAST_ENABLED_CENTER_MINISTER_REQUIRED' })

    const result = await service.handoverCenterMinister(
      request(actor.account.id),
      outgoing.centerId,
      outgoing.person.id,
      incoming.person.id,
      {
        expectedOutgoingPositionVersion: outgoing.position!.version,
        expectedIncomingAccountVersion: incoming.account.version,
        expectedIncomingMembershipVersion: incoming.membership.version,
      },
    )

    expect(result.outgoing).toMatchObject({ personId: outgoing.person.id, revokedAt: expect.any(Date), version: 2 })
    expect(result.incoming).toMatchObject({ personId: incoming.person.id, centerId: outgoing.centerId, version: 1 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: outgoing.account.id } }))
      .toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: incoming.account.id } }))
      .toMatchObject({ adminLevel: 'ADMIN', adminCenterId: outgoing.centerId })
  })

  it('prevents core downgrade for owner, minister, or project-lead positions', async () => {
    const actor = await owner()
    const minister = await formalMember({ adminLevel: 'ADMIN', duty: 'CORE', position: 'CENTER_MINISTER' })

    await expect(service.setCoreMembership(request(actor.account.id), minister.person.id, {
      core: false,
      expectedMembershipVersion: minister.membership.version,
    })).rejects.toMatchObject({ code: 'CORE_REQUIRED_BY_ACTIVE_POSITION' })

    const project = await prisma.project.create({ data: { centerId: minister.centerId, slug: 'project-core-protection', createdByAccountId: actor.account.id } })
    const projectLead = await formalMember({ duty: 'CORE', position: 'PROJECT_LEAD', projectId: project.id, centerId: minister.centerId })
    await expect(service.setCoreMembership(request(actor.account.id), projectLead.person.id, {
      core: false,
      expectedMembershipVersion: projectLead.membership.version,
    })).rejects.toMatchObject({ code: 'CORE_REQUIRED_BY_ACTIVE_POSITION' })
    expect(await prisma.organizationPosition.findUniqueOrThrow({ where: { id: projectLead.position!.id } }))
      .toMatchObject({ revokedAt: null })
  })

  it('keeps the core membership relation synchronized across grant, idempotent retry, retirement, and restoration', async () => {
    const actor = await owner()
    const target = await formalMember({ duty: 'REGULAR' })

    expect(await prisma.coreMemberRelation.findUnique({ where: { personId: target.person.id } })).toBeNull()

    const granted = await service.setCoreMembership(request(actor.account.id), target.person.id, {
      core: true,
      expectedMembershipVersion: target.membership.version,
    })
    const relationAfterGrant = await prisma.coreMemberRelation.findUniqueOrThrow({ where: { personId: target.person.id } })
    expect(granted).toMatchObject({ duty: 'CORE', version: 2 })
    expect(relationAfterGrant).toMatchObject({ personId: target.person.id, retiredAt: null, version: 1 })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: target.person.id }, select: { publicProfileEnabled: true } }))
      .toMatchObject({ publicProfileEnabled: true })

    const retried = await service.setCoreMembership(request(actor.account.id), target.person.id, {
      core: true,
      expectedMembershipVersion: granted.version,
    })
    expect(retried).toMatchObject({ duty: 'CORE', version: 2 })
    expect(await prisma.coreMemberRelation.findUniqueOrThrow({ where: { personId: target.person.id } }))
      .toMatchObject({ id: relationAfterGrant.id, retiredAt: null, version: 1 })

    const retired = await service.setCoreMembership(request(actor.account.id), target.person.id, {
      core: false,
      expectedMembershipVersion: retried.version,
    })
    expect(retired).toMatchObject({ duty: 'REGULAR', version: 3 })
    expect(await prisma.coreMemberRelation.findUniqueOrThrow({ where: { personId: target.person.id } }))
      .toMatchObject({ id: relationAfterGrant.id, retiredAt: expect.any(Date), version: 2 })

    const restored = await service.setCoreMembership(request(actor.account.id), target.person.id, {
      core: true,
      expectedMembershipVersion: retired.version,
    })
    expect(restored).toMatchObject({ duty: 'CORE', version: 4 })
    expect(await prisma.coreMemberRelation.findUniqueOrThrow({ where: { personId: target.person.id } }))
      .toMatchObject({ id: relationAfterGrant.id, retiredAt: null, version: 3 })
  })

  it('grants a project lead atomically with core membership and revokes only the selected project', async () => {
    const actor = await owner()
    const target = await formalMember({ duty: 'REGULAR' })
    const secondProject = await prisma.project.create({ data: { centerId: target.centerId, slug: 'project-second', createdByAccountId: actor.account.id } })
    const firstProject = await prisma.project.create({ data: { centerId: target.centerId, slug: 'project-first', createdByAccountId: actor.account.id } })

    const granted = await service.grantProjectLead(request(actor.account.id), firstProject.id, target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: target.membership.version,
    })
    expect(granted).toMatchObject({ type: 'PROJECT_LEAD', centerId: null, projectId: firstProject.id })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: target.person.id } }))
      .toMatchObject({ duty: 'CORE', version: 2 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.account.id } }))
      .toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null })

    const secondGranted = await service.grantProjectLead(request(actor.account.id), secondProject.id, target.person.id, {
      expectedAccountVersion: target.account.version,
      expectedMembershipVersion: 2,
    })
    expect(secondGranted).toMatchObject({ type: 'PROJECT_LEAD', projectId: secondProject.id })

    const revoked = await service.revokeProjectLead(request(actor.account.id), firstProject.id, target.person.id, {
      expectedPositionVersion: granted.version,
      reason: 'rotation',
    })
    expect(revoked).toMatchObject({ revokedAt: expect.any(Date), reason: 'rotation', version: 2 })
    expect(await prisma.organizationPosition.count({ where: { personId: target.person.id, projectId: secondProject.id, revokedAt: null } })).toBe(1)
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: target.person.id } })).toMatchObject({ duty: 'CORE' })
  })

  it('rejects stale optimistic versions without changing positions, sessions, or audit', async () => {
    const actor = await owner()
    const target = await formalMember({ duty: 'CORE' })
    await activeSession(target.account.id)

    await expect(service.appointAllianceOwner(request(actor.account.id), target.person.id, {
      expectedAccountVersion: target.account.version + 1,
      expectedMembershipVersion: target.membership.version,
    })).rejects.toMatchObject({ code: 'ACCOUNT_VERSION_CONFLICT' })

    expect(await prisma.organizationPosition.count({ where: { personId: target.person.id } })).toBe(0)
    expect(await prisma.session.count({ where: { accountId: target.account.id, revokedAt: null } })).toBe(1)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('projects MEMBER after the last minister or owner position is no longer active', async () => {
    const target = await formalMember({ adminLevel: 'ADMIN', duty: 'CORE', position: 'CENTER_MINISTER' })
    await prisma.organizationPosition.update({ where: { id: target.position!.id }, data: { revokedAt: new Date() } })

    const projected = await prisma.$transaction((tx) => service.syncPermissionProjection(tx, target.person.id))

    expect(projected).toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null })
  })
})
