import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for member avatar HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')

type Session = { cookie: string; csrfToken: string }

describe('member avatar upload and binding HTTP API', () => {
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

  async function login(username: string): Promise<Session> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), csrfToken: response.json().csrfToken }
  }

  function headers(session: Session, requestId: string) {
    return {
      cookie: session.cookie,
      origin: testOrigin,
      'x-csrf-token': session.csrfToken,
      'x-request-id': requestId,
    }
  }

  async function uploadAvatar(session: Session, centerId: string | undefined, requestId: string) {
    const intent = await app.inject({
      method: 'POST',
      url: '/api/v1/members/me/avatar/uploads/intents',
      headers: headers(session, `${requestId}-intent`),
      payload: {
        expectedVersion: 0,
        ...(centerId ? { centerId } : {}),
        fileName: 'member-avatar.png',
        mimeType: 'image/png',
        byteSize: png.length,
        checksumSha256: checksum,
        kind: 'image',
      },
    })
    expect(intent.statusCode, intent.body).toBe(201)
    const complete = await app.inject({
      method: 'POST',
      url: `/api/v1/members/me/avatar/uploads/${intent.json().id}/complete`,
      headers: headers(session, `${requestId}-complete`),
      payload: {
        expectedVersion: intent.json().version,
        parts: [{ partNumber: 1, etag: `${requestId}-etag` }],
        testContentBase64: png.toString('base64'),
      },
    })
    expect(complete.statusCode, complete.body).toBe(200)
    return { intent: intent.json(), complete: complete.json() }
  }

  it('lets an authenticated member upload and bind their own ready image, while anonymous access remains denied', async () => {
    const center = await prisma.center.create({ data: { slug: 'member-avatar-center', name: 'Member Avatar Center' } })
    const member = await createLoginAccount(prisma, 'member-avatar-owner', { studentId: '202608260001' })
    await prisma.person.update({ where: { id: member.personId }, data: { status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const membership = await prisma.centerMembership.create({ data: { personId: member.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })
    await prisma.publicMemberProjection.create({ data: { personId: member.personId, membershipId: membership.id, centerId: center.id, publishedAt: membership.joinedAt } })
    const session = await login(member.username)

    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/v1/members/me/avatar/uploads/intents',
      payload: { expectedVersion: 0, centerId: center.id, fileName: 'avatar.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' },
    })
    expect(anonymous.statusCode).toBe(401)

    const uploaded = await uploadAvatar(session, undefined, 'member-avatar-owned')
    const profile = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: headers(session, 'member-avatar-bind'),
      payload: { expectedVersion: 1, avatarAssetId: uploaded.complete.assetId },
    })

    const saved = await prisma.person.findUniqueOrThrow({ where: { id: member.personId }, select: { avatarAssetId: true, avatarApproved: true, version: true } })
    const publicMembers = await app.inject({ method: 'GET', url: '/api/v1/public/members' })

    expect(profile.statusCode, profile.body).toBe(200)
    expect(uploaded.intent.centerId).toBe(center.id)
    expect(profile.json().avatar).toEqual({ kind: 'asset', publicToken: expect.any(String) })
    expect(saved).toEqual({ avatarAssetId: uploaded.complete.assetId, avatarApproved: true, version: 2 })
    expect(publicMembers.statusCode).toBe(200)
    expect(publicMembers.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ avatar: { kind: 'asset', publicToken: profile.json().avatar.publicToken } }),
    ]))
  })

  it('rejects a member binding an asset uploaded by another account', async () => {
    const center = await prisma.center.create({ data: { slug: 'member-avatar-owner-center', name: 'Member Avatar Owner Center' } })
    const first = await createLoginAccount(prisma, 'member-avatar-first', { studentId: '202608260002' })
    const second = await createLoginAccount(prisma, 'member-avatar-second', { studentId: '202608260003' })
    await prisma.person.updateMany({ where: { id: { in: [first.personId, second.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.createMany({ data: [
      { personId: first.personId, centerId: center.id, source: 'DIRECT_ENTRY' },
      { personId: second.personId, centerId: center.id, source: 'DIRECT_ENTRY' },
    ] })
    const firstSession = await login(first.username)
    const secondSession = await login(second.username)
    const foreign = await uploadAvatar(firstSession, center.id, 'member-avatar-foreign')

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: headers(secondSession, 'member-avatar-foreign-bind'),
      payload: { expectedVersion: 1, avatarAssetId: foreign.complete.assetId },
    })

    expect(response.statusCode).toBe(404)
    expect(response.json()).toMatchObject({ code: 'AVATAR_ASSET_NOT_FOUND' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: second.personId }, select: { avatarAssetId: true, avatarApproved: true, version: true } }))
      .toEqual({ avatarAssetId: null, avatarApproved: false, version: 1 })
  })

  it('allows a preparatory member to bind an avatar but keeps them out of the formal public directory', async () => {
    const center = await prisma.center.create({ data: { slug: 'member-avatar-preparatory-center', name: 'Preparatory Avatar Center' } })
    const member = await createLoginAccount(prisma, 'member-avatar-preparatory', { studentId: '202608260004' })
    const session = await login(member.username)
    const uploaded = await uploadAvatar(session, undefined, 'member-avatar-preparatory')

    const profile = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: headers(session, 'member-avatar-preparatory-bind'),
      payload: { expectedVersion: 1, avatarAssetId: uploaded.complete.assetId },
    })
    const publicMembers = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    const saved = await prisma.person.findUniqueOrThrow({ where: { id: member.personId }, select: { status: true, avatarAssetId: true, avatarApproved: true } })

    expect(profile.statusCode, profile.body).toBe(200)
    expect(uploaded.complete.centerId).toBe(center.id)
    expect(profile.json().avatar).toEqual({ kind: 'asset', publicToken: expect.any(String) })
    expect(saved).toEqual({ status: 'PREPARATORY', avatarAssetId: uploaded.complete.assetId, avatarApproved: false })
    expect(publicMembers.json().items).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: member.person.name }),
    ]))
  })

  it('removes the bound avatar and restores the default avatar without deleting the media asset', async () => {
    const center = await prisma.center.create({ data: { slug: 'member-avatar-delete-center', name: 'Delete Avatar Center' } })
    const member = await createLoginAccount(prisma, 'member-avatar-delete', { studentId: '202608260005' })
    await prisma.person.update({ where: { id: member.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: member.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })
    const session = await login(member.username)
    const uploaded = await uploadAvatar(session, center.id, 'member-avatar-delete')
    const bound = await app.inject({ method: 'PATCH', url: '/api/v1/members/me', headers: headers(session, 'member-avatar-delete-bind'), payload: { expectedVersion: 1, avatarAssetId: uploaded.complete.assetId } })
    const removed = await app.inject({ method: 'DELETE', url: '/api/v1/members/me/avatar', headers: headers(session, 'member-avatar-delete-remove') })

    expect(bound.statusCode).toBe(200)
    expect(removed.statusCode, removed.body).toBe(200)
    expect(removed.json()).toMatchObject({ avatar: { kind: 'default', variant: 'white-hsd' }, version: 3 })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: member.personId }, select: { avatarAssetId: true, avatarApproved: true, version: true } }))
      .toEqual({ avatarAssetId: null, avatarApproved: false, version: 3 })
    expect(await prisma.mediaAsset.findUnique({ where: { id: uploaded.complete.assetId }, select: { id: true } })).toEqual({ id: uploaded.complete.assetId })
  })

  it.each([
    ['ADMIN', 'member-avatar-admin', '202608260006'],
    ['OWNER', 'member-avatar-owner-admin', '202608260007'],
  ] as const)('allows %s to upload and bind an avatar for their own profile', async (adminLevel, username, studentId) => {
    const center = await prisma.center.create({ data: { slug: `member-avatar-${adminLevel.toLowerCase()}`, name: `${adminLevel} Avatar Center` } })
    const account = await createLoginAccount(prisma, username, { adminLevel, adminCenterId: adminLevel === 'ADMIN' ? center.id : undefined, studentId })
    await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: account.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })
    const session = await login(account.username)
    const uploaded = await uploadAvatar(session, center.id, `member-avatar-${adminLevel.toLowerCase()}`)

    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: headers(session, `member-avatar-${adminLevel.toLowerCase()}-bind`),
      payload: { expectedVersion: 1, avatarAssetId: uploaded.complete.assetId },
    })

    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().avatar).toEqual({ kind: 'asset', publicToken: expect.any(String) })
  })

  it.each([
    ['ADMIN', 'member-avatar-admin-remove', '202608260008'],
    ['OWNER', 'member-avatar-owner-remove', '202608260009'],
  ] as const)('allows %s to remove an avatar from their own profile', async (adminLevel, username, studentId) => {
    const center = await prisma.center.create({ data: { slug: `member-avatar-remove-${adminLevel.toLowerCase()}`, name: `${adminLevel} Remove Avatar Center` } })
    const account = await createLoginAccount(prisma, username, { adminLevel, adminCenterId: adminLevel === 'ADMIN' ? center.id : undefined, studentId })
    await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: account.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })
    const session = await login(account.username)
    const uploaded = await uploadAvatar(session, center.id, `member-avatar-${adminLevel.toLowerCase()}-remove`)
    const bound = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: headers(session, `member-avatar-${adminLevel.toLowerCase()}-remove-bind`),
      payload: { expectedVersion: 1, avatarAssetId: uploaded.complete.assetId },
    })
    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/v1/members/me/avatar',
      headers: headers(session, `member-avatar-${adminLevel.toLowerCase()}-remove`),
    })

    expect(bound.statusCode, bound.body).toBe(200)
    expect(removed.statusCode, removed.body).toBe(200)
    expect(removed.json()).toMatchObject({ avatar: { kind: 'default', variant: 'white-hsd' } })
  })
})
