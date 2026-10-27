import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for profile/privacy HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

type Session = { cookie: string; csrfToken: string }

const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i
const avatarPng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const avatarChecksum = createHash('sha256').update(avatarPng).digest('hex')

describe('profile ownership and public privacy HTTP API', () => {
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

  const login = async (username: string): Promise<Session> => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), csrfToken: response.json().csrfToken }
  }

  const patchMe = (session: Session, payload: Record<string, unknown>, requestId: string) => app.inject({
    method: 'PATCH',
    url: '/api/v1/members/me',
    headers: {
      cookie: session.cookie,
      origin: testOrigin,
      'x-csrf-token': session.csrfToken,
      'x-request-id': requestId,
    },
    payload,
  })

  it('lets a member read and version-edit only their own published-safe profile fields', async () => {
    const member = await createLoginAccount(prisma, 'profile-fields-owner', { studentId: '2026100101' })
    const other = await createLoginAccount(prisma, 'profile-fields-other', { studentId: '2026100102' })
    const memberSession = await login('profile-fields-owner')
    const otherSession = await login('profile-fields-other')

    const rawObjectKey = await patchMe(memberSession, {
      expectedVersion: 1,
      avatarAssetId: 'private/raw-object-key',
    }, 'profile-fields-raw-object-key')
    const changed = await patchMe(memberSession, {
      expectedVersion: 1,
      name: 'Updated Member',
      grade: '2027',
      className: '软件工程 2 班',
      biography: 'A public-safe biography.',
    }, 'profile-fields-update')
    const current = await app.inject({ method: 'GET', url: '/api/v1/members/me', headers: { cookie: memberSession.cookie } })
    const forbidden = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/members/${member.personId}/profile`,
      headers: {
        cookie: otherSession.cookie,
        origin: testOrigin,
        'x-csrf-token': otherSession.csrfToken,
        'x-request-id': 'profile-other-update',
      },
      payload: { expectedVersion: 2, name: 'Hijacked Name' },
    })

    expect(rawObjectKey.statusCode).toBe(400)
    expect(rawObjectKey.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({
      id: member.personId,
      name: 'Updated Member',
      grade: '2027',
      className: '软件工程 2 班',
      biography: 'A public-safe biography.',
      avatar: { kind: 'default', variant: 'white-hsd' },
      version: 2,
    })
    expect(current.statusCode).toBe(200)
    expect(current.json()).toMatchObject({ id: member.personId, version: 2 })
    expect(current.body).not.toContain(other.personId)
    expect(forbidden.statusCode).toBe(403)
    expect(forbidden.json()).toMatchObject({ code: 'FORBIDDEN' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: member.personId } })).toMatchObject({
      name: 'Updated Member', grade: '2027', className: '软件工程 2 班',
      avatarAssetId: null, avatarApproved: false, version: 2,
    })
  })

  it('requires the authenticated session CSRF boundary and rejects a stale profile version', async () => {
    const member = await createLoginAccount(prisma, 'profile-version-owner', { studentId: '2026100201' })
    const session = await login('profile-version-owner')
    const withoutCsrf = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie: session.cookie, origin: testOrigin, 'x-request-id': 'profile-no-csrf' },
      payload: { expectedVersion: 1, biography: 'Must not be stored.' },
    })
    const first = await patchMe(session, { expectedVersion: 1, biography: 'First committed biography.' }, 'profile-version-first')
    const stale = await patchMe(session, { expectedVersion: 1, biography: 'Stale overwrite.' }, 'profile-version-stale')

    expect(withoutCsrf.statusCode).toBe(403)
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ biography: 'First committed biography.', version: 2 })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: member.personId } })).toMatchObject({
      bio: 'First committed biography.', version: 2,
    })
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { requestId: assertOpaqueRequestId(first) } })).toMatchObject({
      actorAccountId: member.id,
      action: 'member.profile.updated',
      before: expect.objectContaining({ version: 1 }),
      after: expect.objectContaining({ biography: 'First committed biography.', version: 2 }),
    })
  })

  it('reserves managed profile writes for owners while scoped administrators retain read scope', async () => {
    const media = await prisma.center.create({ data: { slug: 'profile-admin-media', name: 'Profile Admin Media' } })
    const planning = await prisma.center.create({ data: { slug: 'profile-admin-planning', name: 'Profile Admin Planning' } })
    const scopedAdmin = await createLoginAccount(prisma, 'profile-scoped-admin', {
      studentId: '2026100251', adminLevel: 'ADMIN', adminCenterId: media.id,
    })
    const owner = await createLoginAccount(prisma, 'profile-owner-admin', { studentId: '2026100252', adminLevel: 'OWNER' })
    const mediaMember = await createLoginAccount(prisma, 'profile-media-member', { studentId: '2026100253' })
    const planningMember = await createLoginAccount(prisma, 'profile-planning-member', { studentId: '2026100254' })
    await prisma.person.updateMany({
      where: { id: { in: [mediaMember.personId, planningMember.personId] } },
      data: { status: 'FORMAL_MEMBER' },
    })
    await prisma.centerMembership.createMany({ data: [
      { personId: mediaMember.personId, centerId: media.id, source: 'DIRECT_ENTRY' },
      { personId: planningMember.personId, centerId: planning.id, source: 'DIRECT_ENTRY' },
    ] })
    const scopedSession = await login('profile-scoped-admin')
    const ownerSession = await login('profile-owner-admin')
    const adminPatch = (session: Session, personId: string, name: string, requestId: string) => app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/members/${personId}/profile`,
      headers: {
        cookie: session.cookie,
        origin: testOrigin,
        'x-csrf-token': session.csrfToken,
        'x-request-id': requestId,
      },
      payload: { expectedVersion: 1, name },
    })

    const scopedWrite = await adminPatch(scopedSession, mediaMember.personId, 'Scoped Update', 'profile-admin-scoped')
    const privacyAttempt = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/members/${mediaMember.personId}/profile`,
      headers: {
        cookie: scopedSession.cookie,
        origin: testOrigin,
        'x-csrf-token': scopedSession.csrfToken,
        'x-request-id': 'profile-admin-privacy-attempt',
      },
      payload: { expectedVersion: 2, publicProfileEnabled: true },
    })
    const denied = await adminPatch(scopedSession, planningMember.personId, 'Forbidden Update', 'profile-admin-forbidden')
    const global = await adminPatch(ownerSession, planningMember.personId, 'Owner Update', 'profile-owner-global')

    expect(scopedWrite.statusCode).toBe(403)
    expect(scopedWrite.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(privacyAttempt.statusCode).toBe(403)
    expect(privacyAttempt.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: mediaMember.personId } })).toMatchObject({
      publicProfileEnabled: false,
      version: 1,
    })
    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(global.statusCode).toBe(200)
    expect(global.json()).toMatchObject({ id: planningMember.personId, name: 'Owner Update', version: 2 })
    const globalAudit = await prisma.auditEvent.findMany({
      where: { targetId: planningMember.personId, action: 'member.profile.updated' },
      orderBy: { requestId: 'asc' },
    })
    expect(globalAudit).toEqual([
      expect.objectContaining({
        actorAccountId: owner.id,
        action: 'member.profile.updated',
        targetId: planningMember.personId,
        requestId: assertOpaqueRequestId(global),
      }),
    ])
  })

  it('rejects malformed administrator member identifiers before the transactional UUID boundary', async () => {
    await createLoginAccount(prisma, 'profile-path-owner', { studentId: '2026100261', adminLevel: 'OWNER' })
    const ownerSession = await login('profile-path-owner')

    const malformed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/members/not-a-uuid/profile',
      headers: {
        cookie: ownerSession.cookie,
        origin: testOrigin,
        'x-csrf-token': ownerSession.csrfToken,
        'x-request-id': 'profile-malformed-person-id',
      },
      payload: { expectedVersion: 1, name: 'Must Not Run' },
    })

    expect(malformed.statusCode).toBe(400)
    expect(malformed.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('publishes only opted-in safe fields with non-UUID public tokens and approved assets or the fixed white HSD default avatar', async () => {
    const center = await prisma.center.create({ data: { slug: 'profile-public-center', name: 'Profile Public Center' } })
    const assetMember = await createLoginAccount(prisma, 'profile-public-asset', { studentId: '2026100301' })
    const defaultMember = await createLoginAccount(prisma, 'profile-public-default', { studentId: '2026100302' })
    const hiddenMember = await createLoginAccount(prisma, 'profile-public-hidden', { studentId: '2026100303' })
    const approvedMember = await createLoginAccount(prisma, 'profile-public-approved', { studentId: '2026100304' })
    await prisma.person.updateMany({
      where: { id: { in: [assetMember.personId, defaultMember.personId, hiddenMember.personId, approvedMember.personId] } },
      data: { status: 'FORMAL_MEMBER', contact: 'private-contact', avatarObjectKey: 'private/raw-object-key' },
    })
    await prisma.centerMembership.createMany({ data: [
      { personId: assetMember.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      { personId: defaultMember.personId, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      { personId: hiddenMember.personId, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      { personId: approvedMember.personId, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
    ] })
    const memberships = await prisma.centerMembership.findMany({
      where: { personId: { in: [assetMember.personId, defaultMember.personId, hiddenMember.personId, approvedMember.personId] } },
      select: { personId: true, id: true, centerId: true, joinedAt: true },
    })
    const approvedUpload = await prisma.upload.create({
      data: {
        centerId: center.id, createdByAccountId: assetMember.id, fileName: 'approved-avatar.png',
        declaredMimeType: 'image/png', declaredByteSize: avatarPng.length, checksumSha256: avatarChecksum,
        kind: 'IMAGE', status: 'READY', objectKey: 'profile-approved-avatar-original',
        storageUploadId: 'profile-approved-avatar-upload', expiresAt: new Date(Date.now() + 60_000), completedAt: new Date(),
      },
    })
    const approvedAsset = await prisma.mediaAsset.create({
      data: {
        uploadId: approvedUpload.id, centerId: center.id, kind: 'IMAGE', mimeType: 'image/png',
        byteSize: avatarPng.length, checksumSha256: avatarChecksum, objectKey: approvedUpload.objectKey,
        safeObjectKey: 'profile-approved-avatar-safe', status: 'READY', publicToken: 'avatar-approved-public-token',
      },
    })
    await prisma.person.update({
      where: { id: approvedMember.personId },
      data: {
        name: 'Authoritatively Approved Member', publicProfileEnabled: true,
        avatarAssetId: approvedAsset.id, avatarApproved: true,
      },
    })
    await prisma.publicMemberProjection.createMany({
      data: memberships.map((membership) => ({
        personId: membership.personId,
        membershipId: membership.id,
        centerId: membership.centerId,
        publishedAt: membership.joinedAt,
      })),
    })
    await prisma.coreMemberRelation.create({ data: { personId: assetMember.personId } })
    const legacyProjection = await prisma.publicMemberProjection.findUniqueOrThrow({
      where: { personId: assetMember.personId },
      select: { publicId: true },
    })
    const assetSession = await login('profile-public-asset')
    const defaultSession = await login('profile-public-default')

    const assetOptIn = await patchMe(assetSession, {
      expectedVersion: 1,
      name: 'Public Asset Member',
      grade: '2026',
      className: 'Class A',
      biography: 'Published biography.',
      publicProfileEnabled: true,
      avatarAssetId: approvedAsset.id,
    }, 'profile-public-asset-opt-in')
    const toggleLoophole = await patchMe(defaultSession, {
      expectedVersion: 1,
      avatarVisible: false,
    }, 'profile-default-toggle-rejected')
    const defaultOptIn = await patchMe(defaultSession, {
      expectedVersion: 1,
      name: 'Public Default Member',
      publicProfileEnabled: true,
      avatarAssetId: null,
    }, 'profile-public-default-opt-in')
    const list = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    expect(assetOptIn.statusCode).toBe(200)
    expect(toggleLoophole.statusCode).toBe(400)
    expect(toggleLoophole.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(defaultOptIn.statusCode).toBe(200)
    expect(list.statusCode).toBe(200)
    expect(list.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        publicId: expect.any(String),
        name: 'Public Asset Member',
        grade: '2026',
        className: 'Class A',
        biography: 'Published biography.',
        avatar: { kind: 'asset', publicToken: approvedAsset.publicToken },
        center: { publicSlug: 'profile-public-center', name: 'Profile Public Center' },
        duty: 'CORE',
        honors: [],
      }),
      expect.objectContaining({
        publicId: expect.any(String),
        avatar: { kind: 'default', variant: 'white-hsd' },
      }),
      expect.objectContaining({
        publicId: expect.any(String),
        avatar: { kind: 'asset', publicToken: approvedAsset.publicToken },
      }),
    ]))
    const assetPublicMember = list.json().items.find((member: { name: string }) => member.name === 'Public Asset Member')
    expect(assetPublicMember).toBeDefined()
    expect(assetPublicMember).not.toHaveProperty('id')
    expect(assetPublicMember.center).not.toHaveProperty('id')
    expect(assetPublicMember.center).not.toHaveProperty('slug')
    expect(list.json().items).not.toEqual(expect.arrayContaining([expect.objectContaining({ publicId: hiddenMember.personId })]))
    const detail = await app.inject({ method: 'GET', url: `/api/v1/public/members/${assetPublicMember.publicId}` })
    const legacyDetail = await app.inject({ method: 'GET', url: `/api/v1/public/members/${legacyProjection.publicId}` })
    const coreMembers = await app.inject({ method: 'GET', url: '/api/v1/public/core-members' })
    const centerDetail = await app.inject({ method: 'GET', url: '/api/v1/public/centers/profile-public-center' })
    expect(detail.statusCode).toBe(200)
    expect(legacyDetail.statusCode).toBe(200)
    expect(coreMembers.statusCode).toBe(200)
    expect(centerDetail.statusCode).toBe(200)
    const anonymousPayloads = JSON.stringify({
      list: list.json(),
      detail: detail.json(),
      legacyDetail: legacyDetail.json(),
      coreMembers: coreMembers.json(),
      centerDetail: centerDetail.json(),
    })
    expect(anonymousPayloads).not.toMatch(UUID_PATTERN)
    expect(detail.json()).toMatchObject({ publicId: assetPublicMember.publicId, avatar: { kind: 'asset', publicToken: approvedAsset.publicToken } })
    expect(legacyDetail.json().publicId).toBe(assetPublicMember.publicId)
    expect(legacyDetail.json().publicId).not.toBe(legacyProjection.publicId)
    expect(await prisma.person.findUniqueOrThrow({ where: { id: assetMember.personId } })).toMatchObject({
      avatarAssetId: approvedAsset.id,
      avatarApproved: true,
    })
    expect(JSON.stringify({ list: list.json(), detail: detail.json() })).not.toMatch(
      /studentId|private-contact|account|session|internalNote|avatarObjectKey|private\/raw-object-key/,
    )
    expect(JSON.stringify({ list: list.json(), detail: detail.json() })).not.toContain(assetMember.personId)
    expect(JSON.stringify({ list: list.json(), detail: detail.json() })).not.toContain(center.id)
  })

  it('serves a bound avatar through its public token and revokes the same URL only when public eligibility changes', async () => {
    const center = await prisma.center.create({ data: { slug: 'avatar-capability-center', name: 'Avatar capability center' } })
    const owner = await createLoginAccount(prisma, 'avatar-capability-owner', {
      studentId: '2026100401', adminLevel: 'OWNER',
    })
    const ownerSession = await login(owner.username)
    const uploadIntent = await app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents',
      headers: { cookie: ownerSession.cookie, origin: testOrigin, 'x-csrf-token': ownerSession.csrfToken, 'x-request-id': 'avatar-upload-intent' },
      payload: {
        expectedVersion: 0, centerId: center.id, fileName: 'approved-avatar.png', mimeType: 'image/png',
        byteSize: avatarPng.length, checksumSha256: avatarChecksum, kind: 'image',
      },
    })
    expect(uploadIntent.statusCode, uploadIntent.body).toBe(201)
    const upload = await app.inject({
      method: 'POST', url: `/api/v1/admin/uploads/${uploadIntent.json().id}/complete`,
      headers: { cookie: ownerSession.cookie, origin: testOrigin, 'x-csrf-token': ownerSession.csrfToken, 'x-request-id': 'avatar-upload-complete' },
      payload: {
        expectedVersion: uploadIntent.json().version,
        parts: [{ partNumber: 1, etag: 'avatar-etag' }], testContentBase64: avatarPng.toString('base64'),
      },
    })
    expect(upload.statusCode).toBe(200)
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { uploadId: uploadIntent.json().id } })
    const member = await createLoginAccount(prisma, 'avatar-capability-member', { studentId: '2026100402' })
    await prisma.person.update({
      where: { id: member.personId },
      data: { status: 'FORMAL_MEMBER', publicProfileEnabled: true, avatarAssetId: asset.id, avatarApproved: true },
    })
    const membership = await prisma.centerMembership.create({
      data: { personId: member.personId, centerId: center.id, source: 'DIRECT_ENTRY' },
    })
    const projection = await prisma.publicMemberProjection.create({
      data: { personId: member.personId, membershipId: membership.id, centerId: center.id, publishedAt: membership.joinedAt },
    })

    const listing = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    expect(listing.statusCode).toBe(200)
    const publicMember = listing.json().items.find((item: { publicId: string }) => item.publicId === projection.publicToken)
    expect(publicMember).toMatchObject({ avatar: { kind: 'asset', publicToken: asset.publicToken } })
    expect(JSON.stringify(publicMember)).not.toContain(asset.id)
    expect(JSON.stringify(publicMember)).not.toContain(asset.objectKey)
    const publicUrl = `/api/v1/public/media/${asset.publicToken}`
    const available = await app.inject({ method: 'GET', url: publicUrl })
    expect(available.statusCode).toBe(200)
    expect(available.rawPayload).toEqual(avatarPng)

    await prisma.person.update({ where: { id: member.personId }, data: { avatarApproved: false } })
    expect((await app.inject({ method: 'GET', url: publicUrl })).statusCode).toBe(200)

    await prisma.person.update({ where: { id: member.personId }, data: { avatarApproved: true, publicProfileEnabled: false } })
    expect((await app.inject({ method: 'GET', url: publicUrl })).statusCode).toBe(200)

    await prisma.person.update({ where: { id: member.personId }, data: { publicProfileEnabled: true } })
    await prisma.centerMembership.update({ where: { id: membership.id }, data: { endedAt: new Date() } })
    expect((await app.inject({ method: 'GET', url: publicUrl })).statusCode).toBe(404)

    await prisma.centerMembership.update({ where: { id: membership.id }, data: { endedAt: null } })
    await prisma.center.update({ where: { id: center.id }, data: { active: false } })
    expect((await app.inject({ method: 'GET', url: publicUrl })).statusCode).toBe(404)
  })
})
