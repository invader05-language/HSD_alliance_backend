import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { MembersService } from '../src/members/members.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, sessionCookie, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for member HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

const baizeDirections = ['HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT']

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((complete) => { resolve = complete })
  return { promise, resolve }
}

async function waitForBlockedDatabaseTransaction(prisma: PrismaClient): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const [activity] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
      ) AS waiting
    `
    if (activity?.waiting) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Expected profile update to wait on the person row lock')
}

describe('member and public directory HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  it('reads and updates only the authenticated person profile without accepting identity or access fields', async () => {
    const owner = await createLoginAccount(prisma, 'profile-owner', { studentId: '2026001001' })
    const other = await createLoginAccount(prisma, 'profile-other', { studentId: '2026001002' })
    await prisma.person.update({ where: { id: owner.personId }, data: { contact: 'old-contact', bio: 'old bio' } })
    await prisma.person.update({ where: { id: other.personId }, data: { name: 'Other Person' } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'profile-owner', password: 'safe-password' } })
    const cookie = authCookies(login.headers['set-cookie'])

    const current = await app.inject({ method: 'GET', url: '/api/v1/members/me', headers: { cookie } })
    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken },
      payload: { expectedVersion: 1, name: 'Updated Person', contact: 'new-contact', bio: 'new bio' },
    })
    const malicious = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken },
      payload: { expectedVersion: 2, studentId: '2026999999', className: 'Injected Class', status: 'FORMAL_MEMBER', avatarObjectKey: 'private-key', adminLevel: 'OWNER' },
    })
    const nullName = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken },
      payload: { expectedVersion: 2, name: null },
    })

    expect(current.statusCode).toBe(200)
    expect(current.json()).toMatchObject({ id: owner.personId, studentId: '2026001001', contact: 'old-contact', bio: 'old bio' })
    expect(current.body).not.toContain('Other Person')
    expect(current.body).not.toContain('passwordHash')
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ id: owner.personId, name: 'Updated Person', contact: 'new-contact', bio: 'new bio' })
    expect(malicious.statusCode).toBe(400)
    expect(malicious.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(nullName.statusCode).toBe(400)
    expect(nullName.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: owner.personId } })).toMatchObject({
      studentId: '2026001001', className: '软件工程 1 班', name: 'Updated Person', contact: 'new-contact', bio: 'new bio', avatarObjectKey: null,
    })
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { action: 'member.profile.updated' } })).toMatchObject({
      actorAccountId: owner.id,
      targetId: owner.personId,
      before: { name: '测试成员', contact: 'old-contact', bio: 'old bio' },
      after: { name: 'Updated Person', contact: 'new-contact', bio: 'new bio' },
    })
  })

  it('records the locked overwritten profile state as the audit before snapshot under a concurrent update', async () => {
    const owner = await createLoginAccount(prisma, 'profile-concurrency-owner', { studentId: '2026001003' })
    await prisma.person.update({ where: { id: owner.personId }, data: { contact: 'initial-contact' } })
    const personLocked = deferred()
    const releaseConcurrentUpdate = deferred()
    const concurrentUpdate = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${owner.personId}::uuid FOR UPDATE`
      personLocked.resolve()
      await releaseConcurrentUpdate.promise
      await tx.person.update({ where: { id: owner.personId }, data: { contact: 'concurrent-contact' } })
    })
    await personLocked.promise

    const update = app.get(MembersService).updateMyProfile(
      owner.id,
      owner.personId,
      'profile-concurrency-request',
      { expectedVersion: 1, contact: 'final-contact' },
    )

    try {
      await waitForBlockedDatabaseTransaction(prisma)
    } finally {
      releaseConcurrentUpdate.resolve()
      await concurrentUpdate
    }

    await update
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { requestId: 'profile-concurrency-request' } })
    expect(audit).toMatchObject({
      before: { name: '测试成员', contact: 'concurrent-contact', bio: null },
      after: { name: '测试成员', contact: 'final-contact', bio: null },
    })
  })

  it('publishes every current formal member projection through a privacy-safe default-avatar projection', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: 'Baize' } })
    const inactive = await prisma.center.create({ data: { slug: 'inactive', name: 'Inactive', active: false } })
    const visible = await prisma.person.create({ data: { studentId: '2026001101', name: 'Visible Person', grade: '2026', className: 'Class A', status: 'FORMAL_MEMBER', bio: 'public bio', publicProfileEnabled: false } })
    const baizePerson = await prisma.person.create({ data: { studentId: '2026001102', name: 'Baize Person', grade: '2026', className: 'Class B', status: 'FORMAL_MEMBER', baizeDirection: baizeDirections[0], avatarObjectKey: 'private/avatar-key', publicProfileEnabled: false } })
    const preparatory = await prisma.person.create({ data: { studentId: '2026001103', name: 'Preparatory Person', grade: '2026', className: 'Class C', status: 'PREPARATORY', publicProfileEnabled: true } })
    const ended = await prisma.person.create({ data: { studentId: '2026001104', name: 'Former Person', grade: '2026', className: 'Class D', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const inactivePerson = await prisma.person.create({ data: { studentId: '2026001105', name: 'Inactive Person', grade: '2026', className: 'Class E', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    await prisma.centerMembership.createMany({ data: [
      { personId: visible.id, centerId: media.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      { personId: baizePerson.id, centerId: baize.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      { personId: ended.id, centerId: media.id, duty: 'REGULAR', source: 'DIRECT_ENTRY', endedAt: new Date() },
      { personId: inactivePerson.id, centerId: inactive.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
    ] })
    const firstMemberships = await prisma.centerMembership.findMany({
      where: { personId: { in: [visible.id, baizePerson.id, ended.id, inactivePerson.id] } },
      select: { personId: true, id: true, centerId: true, joinedAt: true },
    })
    const legacyPublicIds: Record<string, string> = {
      [visible.id]: '20000000-0000-4000-8000-000000000001',
      [baizePerson.id]: '20000000-0000-4000-8000-000000000002',
      [ended.id]: '20000000-0000-4000-8000-000000000003',
      [inactivePerson.id]: '20000000-0000-4000-8000-000000000004',
    }
    const publicTokens: Record<string, string> = {
      [visible.id]: 'a0000000000000000000000000000001',
      [baizePerson.id]: 'a0000000000000000000000000000002',
      [ended.id]: 'a0000000000000000000000000000003',
      [inactivePerson.id]: 'a0000000000000000000000000000004',
    }
    await prisma.publicMemberProjection.createMany({
      data: firstMemberships.map((membership) => ({
        publicId: legacyPublicIds[membership.personId],
        publicToken: publicTokens[membership.personId],
        personId: membership.personId,
        membershipId: membership.id,
        centerId: membership.centerId,
        publishedAt: membership.joinedAt,
      })),
    })

    const list = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    const detail = await app.inject({ method: 'GET', url: `/api/v1/public/members/${legacyPublicIds[baizePerson.id]}` })
    const internalIdentity = await app.inject({ method: 'GET', url: `/api/v1/public/members/${baizePerson.id}` })
    const hidden = await app.inject({ method: 'GET', url: `/api/v1/public/members/${preparatory.id}` })

    expect(list.statusCode).toBe(200)
    expect(list.json().items.map((member: Record<string, unknown>) => ({
      publicId: member.publicId,
      name: member.name,
      center: member.center,
      duty: member.duty,
    }))).toEqual([
      { publicId: publicTokens[visible.id], name: 'Visible Person', center: { publicSlug: 'new-media', name: 'New Media' }, duty: 'REGULAR' },
      { publicId: publicTokens[baizePerson.id], name: 'Baize Person', center: { publicSlug: 'baize-development', name: 'Baize' }, duty: 'CORE' },
    ])
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({ publicId: publicTokens[baizePerson.id], baizeDirection: baizeDirections[0], center: { publicSlug: 'baize-development', name: 'Baize' } })
    expect(detail.json()).not.toHaveProperty('id')
    expect(internalIdentity.statusCode).toBe(404)
    expect(hidden.statusCode).toBe(404)
    expect(JSON.stringify(list.json())).not.toContain(visible.id)
    expect(JSON.stringify(list.json())).not.toContain(baizePerson.id)
    expect(JSON.stringify(list.json())).not.toContain(media.id)
    expect(JSON.stringify(list.json())).not.toContain(baize.id)
    expect(JSON.stringify(list.json())).not.toContain('studentId')
    expect(JSON.stringify(list.json())).not.toContain('2026001101')
    expect(JSON.stringify(list.json())).not.toContain('avatarObjectKey')
    expect(JSON.stringify(list.json())).not.toContain('private/avatar-key')
    expect(JSON.stringify(list.json())).not.toContain('contact')
  })

  it('lists formal active manual core members without publishing a center leader solely for leadership', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const inactiveCenter = await prisma.center.create({ data: { slug: 'inactive', name: 'Inactive', active: false } })
    const core = await prisma.person.create({ data: { studentId: '2026001201', name: 'Core Person', grade: '2026', className: 'Class A', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const manualCore = await prisma.person.create({ data: { studentId: '2026001202', name: 'Manual Core', grade: '2026', className: 'Class B', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const preparatory = await prisma.person.create({ data: { studentId: '2026001203', name: 'Preparatory Core', grade: '2026', className: 'Class C', status: 'PREPARATORY', publicProfileEnabled: true } })
    const leader = await prisma.person.create({ data: { studentId: '2026001204', name: 'Center Leader', grade: '2026', className: 'Class D', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const former = await prisma.person.create({ data: { studentId: '2026001205', name: 'Former Core', grade: '2026', className: 'Class E', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const inactiveCore = await prisma.person.create({ data: { studentId: '2026001206', name: 'Inactive Core', grade: '2026', className: 'Class F', status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    await prisma.centerMembership.create({ data: { personId: core.id, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.centerMembership.createMany({ data: [
      { personId: manualCore.id, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      { personId: leader.id, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      { personId: former.id, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY', endedAt: new Date() },
      { personId: inactiveCore.id, centerId: inactiveCenter.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
    ] })
    const coreMemberships = await prisma.centerMembership.findMany({
      where: { personId: { in: [core.id, manualCore.id, leader.id, former.id, inactiveCore.id] } },
      select: { personId: true, id: true, centerId: true, joinedAt: true },
    })
    const coreLegacyPublicIds: Record<string, string> = {
      [core.id]: '30000000-0000-4000-8000-000000000001',
      [manualCore.id]: '30000000-0000-4000-8000-000000000002',
      [leader.id]: '30000000-0000-4000-8000-000000000003',
      [former.id]: '30000000-0000-4000-8000-000000000004',
      [inactiveCore.id]: '30000000-0000-4000-8000-000000000005',
    }
    const corePublicTokens: Record<string, string> = {
      [core.id]: 'b0000000000000000000000000000001',
      [manualCore.id]: 'b0000000000000000000000000000002',
      [leader.id]: 'b0000000000000000000000000000003',
      [former.id]: 'b0000000000000000000000000000004',
      [inactiveCore.id]: 'b0000000000000000000000000000005',
    }
    await prisma.publicMemberProjection.createMany({
      data: coreMemberships.map((membership) => ({
        publicId: coreLegacyPublicIds[membership.personId],
        publicToken: corePublicTokens[membership.personId],
        personId: membership.personId,
        membershipId: membership.id,
        centerId: membership.centerId,
        publishedAt: membership.joinedAt,
      })),
    })
    await prisma.coreMemberRelation.createMany({ data: [
      { personId: core.id }, { personId: manualCore.id }, { personId: preparatory.id }, { personId: former.id }, { personId: inactiveCore.id },
    ] })
    await prisma.centerLeadership.create({ data: { centerId: center.id, personId: leader.id, appointedByAccountId: '00000000-0000-0000-0000-000000000001' } })

    const response = await app.inject({ method: 'GET', url: '/api/v1/public/core-members' })

    expect(response.statusCode).toBe(200)
    expect(response.json().items.map((member: Record<string, unknown>) => ({ publicId: member.publicId, duty: member.duty }))).toEqual([
      { publicId: corePublicTokens[core.id], duty: 'CORE' },
    ])
    expect(JSON.stringify(response.json())).not.toContain(core.id)
    expect(JSON.stringify(response.json())).not.toContain(manualCore.id)
    expect(JSON.stringify(response.json())).not.toContain(leader.id)
    expect(JSON.stringify(response.json())).not.toContain(preparatory.id)
    expect(JSON.stringify(response.json())).not.toContain(former.id)
    expect(JSON.stringify(response.json())).not.toContain(inactiveCore.id)
  })

  it('does not publish a public opted-in regular member solely because they have a CenterLeadership record', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const leader = await prisma.person.create({
      data: {
        studentId: '2026001207',
        name: 'Leadership Only',
        grade: '2026',
        className: 'Class G',
        status: 'FORMAL_MEMBER',
        publicProfileEnabled: true,
      },
    })
    const membership = await prisma.centerMembership.create({ data: { personId: leader.id, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' } })
    await prisma.publicMemberProjection.create({
      data: { personId: leader.id, membershipId: membership.id, centerId: center.id, publishedAt: membership.joinedAt },
    })
    await prisma.centerLeadership.create({
      data: { centerId: center.id, personId: leader.id, appointedByAccountId: '00000000-0000-0000-0000-000000000001' },
    })

    const response = await app.inject({ method: 'GET', url: '/api/v1/public/core-members' })

    expect(response.statusCode).toBe(200)
    expect(response.json().items).toEqual([])
  })

  it('lets an owner provision safe managed-member metadata and reports duplicate student IDs at the field', async () => {
    await createLoginAccount(prisma, 'owner-member-api', { adminLevel: 'OWNER', studentId: '2026001301' })
    const center = await prisma.center.create({ data: { slug: 'baize-development', name: 'Baize' } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'owner-member-api', password: 'safe-password' } })
    const headers = { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken }
    const payload = { name: 'Provisioned Person', studentId: '2026001302', grade: '2026', className: 'Class A', identity: 'formal-member', centerId: center.id, duty: 'CORE', baizeDirection: baizeDirections[4] }

    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/members', headers, payload })
    const duplicate = await app.inject({ method: 'POST', url: '/api/v1/admin/members', headers, payload })

    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ personId: expect.any(String), accountId: expect.any(String), username: '2026001302', mustChangePassword: true })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: created.json().personId }, select: { publicProfileEnabled: true } }))
      .toMatchObject({ publicProfileEnabled: true })
    expect(created.body).not.toContain('hsd1314')
    expect(created.body).not.toContain('passwordHash')
    expect(duplicate.statusCode).toBe(409)
    expect(duplicate.json()).toMatchObject({ code: 'ACCOUNT_ALREADY_EXISTS', fieldErrors: { studentId: expect.any(String) } })
  })

  it('creates an immediately public projection for a directly provisioned formal member', async () => {
    await createLoginAccount(prisma, 'owner-direct-projection', { adminLevel: 'OWNER', studentId: '2026001311' })
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'owner-direct-projection', password: 'safe-password' },
    })
    const ownerHeaders = {
      cookie: authCookies(ownerLogin.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': ownerLogin.json().csrfToken,
    }
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/members',
      headers: ownerHeaders,
      payload: {
        name: 'Direct Projection Member',
        studentId: '2026001312',
        grade: '2026',
        className: 'Class B',
        identity: 'formal-member',
        centerId: center.id,
      },
    })
    const personId = created.json().personId as string
    const createdPerson = await prisma.person.findUniqueOrThrow({ where: { id: personId } })
    const projection = await prisma.publicMemberProjection.findUniqueOrThrow({
      where: { personId },
      select: { publicId: true, publicToken: true, personId: true, centerId: true, membership: { select: { endedAt: true } } },
    })
    const beforeConsent = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    const initialLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: '2026001312', password: 'hsd1314' },
    })
    const passwordChanged = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: {
        cookie: authCookies(initialLogin.headers['set-cookie']),
        origin: testOrigin,
        'x-csrf-token': initialLogin.json().csrfToken,
      },
      payload: { newPassword: 'direct-member-password' },
    })
    const optedIn = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: {
        cookie: authCookies(passwordChanged.headers['set-cookie']),
        origin: testOrigin,
        'x-csrf-token': passwordChanged.json().csrfToken,
      },
      payload: { expectedVersion: 1, publicProfileEnabled: true },
    })
    const afterConsent = await app.inject({ method: 'GET', url: '/api/v1/public/members' })

    expect(created.statusCode).toBe(201)
    expect(createdPerson).toMatchObject({ status: 'FORMAL_MEMBER', publicProfileEnabled: false })
    expect(projection).toEqual({ publicId: expect.any(String), publicToken: expect.stringMatching(/^[0-9a-f]{32}$/), personId, centerId: center.id, membership: { endedAt: null } })
    expect(beforeConsent.json().items).toEqual([
      expect.objectContaining({ publicId: projection.publicToken, center: { publicSlug: 'new-media', name: 'New Media' } }),
    ])
    expect(initialLogin.statusCode).toBe(201)
    expect(passwordChanged.statusCode).toBe(201)
    expect(optedIn.statusCode).toBe(200)
    expect(afterConsent.json().items).toEqual([
      expect.objectContaining({ publicId: projection.publicToken, center: { publicSlug: 'new-media', name: 'New Media' } }),
    ])
    expect(JSON.stringify(afterConsent.json())).not.toContain(personId)
    expect(JSON.stringify(afterConsent.json())).not.toContain(center.id)
  })

  it('allows scoped admins to read their own center members but reserves managed-member provisioning for owners', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: 'Planning' } })
    await createLoginAccount(prisma, 'scoped-admin', { adminLevel: 'ADMIN', adminCenterId: media.id, studentId: '2026001401' })
    await createLoginAccount(prisma, 'unscoped-admin', { adminLevel: 'ADMIN', studentId: '2026001402' })
    const mediaMember = await prisma.person.create({ data: { studentId: '2026001403', name: 'Media Member', grade: '2026', className: 'Class A', status: 'FORMAL_MEMBER' } })
    const planningMember = await prisma.person.create({ data: { studentId: '2026001404', name: 'Planning Member', grade: '2026', className: 'Class B', status: 'FORMAL_MEMBER' } })
    const preparatory = await prisma.person.create({ data: { studentId: '2026001405', name: 'Prep Member', grade: '2026', className: 'Class C', status: 'PREPARATORY' } })
    await prisma.centerMembership.createMany({ data: [
      { personId: mediaMember.id, centerId: media.id, source: 'DIRECT_ENTRY' },
      { personId: planningMember.id, centerId: planning.id, source: 'DIRECT_ENTRY' },
    ] })
    const scopedLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'scoped-admin', password: 'safe-password' } })
    const scopedHeaders = { cookie: authCookies(scopedLogin.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': scopedLogin.json().csrfToken }
    const allowed = await app.inject({ method: 'POST', url: '/api/v1/admin/members', headers: scopedHeaders, payload: { name: 'Scoped New', studentId: '2026001406', grade: '2026', className: 'Class D', identity: 'formal-member', centerId: media.id } })
    const otherCenter = await app.inject({ method: 'POST', url: '/api/v1/admin/members', headers: scopedHeaders, payload: { name: 'Wrong Center', studentId: '2026001407', grade: '2026', className: 'Class E', identity: 'formal-member', centerId: planning.id } })
    const preparatoryCreate = await app.inject({ method: 'POST', url: '/api/v1/admin/members', headers: scopedHeaders, payload: { name: 'Scoped Prep', studentId: '2026001408', grade: '2026', className: 'Class F', identity: 'preparatory' } })
    const listed = await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: { cookie: scopedHeaders.cookie } })
    const unscopedLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'unscoped-admin', password: 'safe-password' } })
    const unscoped = await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: { cookie: sessionCookie(unscopedLogin.headers['set-cookie']) } })

    expect(allowed.statusCode).toBe(403)
    expect(allowed.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(otherCenter.statusCode).toBe(403)
    expect(preparatoryCreate.statusCode).toBe(403)
    expect(listed.statusCode).toBe(200)
    expect(listed.json().items).toEqual(expect.arrayContaining([expect.objectContaining({
      id: mediaMember.id,
      studentId: '2026001403',
      membership: expect.objectContaining({ version: 1 }),
    })]))
    expect(listed.json().items).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: planningMember.id }), expect.objectContaining({ id: preparatory.id }),
    ]))
    expect(unscoped.statusCode).toBe(403)
  })
})
