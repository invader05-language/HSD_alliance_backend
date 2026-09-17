import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import {
  bootstrapPhaseOne,
  type BootstrapEnvironment,
  PHASE_ONE_CENTERS,
} from '../src/prisma/phase-one-seed'
import { PasswordService } from '../src/auth/password.service'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

process.env.DATABASE_URL = testDatabaseUrl

const ownerEnvironment = (overrides: Partial<BootstrapEnvironment> = {}): BootstrapEnvironment => ({
  NODE_ENV: 'test',
  BOOTSTRAP_OWNER_STUDENT_ID: '2026000001',
  BOOTSTRAP_OWNER_NAME: 'Initial Owner',
  BOOTSTRAP_OWNER_GRADE: '2026',
  BOOTSTRAP_OWNER_CLASS_NAME: 'Software Engineering 1',
  ...overrides,
})

describe('phase-one operational contract', () => {
  const prisma = new PrismaClient()
  const passwords = new PasswordService()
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

  it('seeds exactly the four stable centers and is idempotent', async () => {
    await bootstrapPhaseOne(prisma, ownerEnvironment({
      BOOTSTRAP_OWNER_STUDENT_ID: undefined,
      BOOTSTRAP_OWNER_NAME: undefined,
      BOOTSTRAP_OWNER_GRADE: undefined,
      BOOTSTRAP_OWNER_CLASS_NAME: undefined,
    }))
    await bootstrapPhaseOne(prisma, ownerEnvironment({
      BOOTSTRAP_OWNER_STUDENT_ID: undefined,
      BOOTSTRAP_OWNER_NAME: undefined,
      BOOTSTRAP_OWNER_GRADE: undefined,
      BOOTSTRAP_OWNER_CLASS_NAME: undefined,
    }))

    expect(await prisma.center.findMany({ orderBy: { slug: 'asc' } })).toEqual(
      [...PHASE_ONE_CENTERS]
        .sort((left, right) => left.slug.localeCompare(right.slug))
        .map((center) => expect.objectContaining(center)),
    )
    expect(await prisma.center.count({ where: { slug: 'baize' } })).toBe(0)
  })

  it('reconciles canonical center names and active state by stable slug', async () => {
    await prisma.center.create({ data: { slug: 'baize-development', name: 'Legacy Baize Name', active: true } })
    await prisma.center.create({ data: { slug: 'new-media', name: '新媒体中心', active: false } })

    await bootstrapPhaseOne(prisma, ownerEnvironment({
      BOOTSTRAP_OWNER_STUDENT_ID: undefined,
      BOOTSTRAP_OWNER_NAME: undefined,
      BOOTSTRAP_OWNER_GRADE: undefined,
      BOOTSTRAP_OWNER_CLASS_NAME: undefined,
    }))

    expect(await prisma.center.findUniqueOrThrow({ where: { slug: 'baize-development' } }))
      .toMatchObject({ name: '白泽开发中心', active: true })
    expect(await prisma.center.findUniqueOrThrow({ where: { slug: 'new-media' } }))
      .toMatchObject({ name: '新媒体中心', active: true })
  })

  it('creates an explicit development owner with a forced initial-password change without exposing the password', async () => {
    await bootstrapPhaseOne(prisma, ownerEnvironment())
    await bootstrapPhaseOne(prisma, ownerEnvironment())

    const person = await prisma.person.findUniqueOrThrow({ where: { studentId: '2026000001' } })
    const account = await prisma.account.findUniqueOrThrow({ where: { username: '2026000001' } })
    expect(person).toMatchObject({ name: 'Initial Owner', status: 'FORMAL_MEMBER' })
    expect(account).toMatchObject({ personId: person.id, adminLevel: 'OWNER', mustChangePassword: true })
    expect(account.passwordHash).not.toContain('hsd1314')
    await expect(passwords.verify(account.passwordHash, 'hsd1314')).resolves.toBe(true)
  })

  it('preserves an existing owner and refuses to silently treat a member account as the bootstrap owner', async () => {
    await bootstrapPhaseOne(prisma, ownerEnvironment({ BOOTSTRAP_OWNER_PASSWORD: 'original-owner-password' }))
    const original = await prisma.account.findUniqueOrThrow({ where: { username: '2026000001' } })
    await prisma.person.update({ where: { id: original.personId }, data: { name: 'Edited Owner Name' } })

    await bootstrapPhaseOne(prisma, ownerEnvironment({
      BOOTSTRAP_OWNER_NAME: 'Replacement Name',
      BOOTSTRAP_OWNER_PASSWORD: 'replacement-password',
    }))
    const preserved = await prisma.account.findUniqueOrThrow({ where: { id: original.id } })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: original.personId } }))
      .toMatchObject({ name: 'Edited Owner Name' })
    expect(preserved.passwordHash).toBe(original.passwordHash)
    await expect(passwords.verify(preserved.passwordHash, 'original-owner-password')).resolves.toBe(true)

    await prisma.account.update({ where: { id: original.id }, data: { adminLevel: 'MEMBER' } })
    await expect(bootstrapPhaseOne(prisma, ownerEnvironment({ BOOTSTRAP_OWNER_PASSWORD: 'another-password' })))
      .rejects.toThrow('already exists without owner qualification')
    expect(await prisma.account.findUniqueOrThrow({ where: { id: original.id } }))
      .toMatchObject({ adminLevel: 'MEMBER' })
  })

  it('refuses insecure or incomplete production owner bootstrap', async () => {
    await expect(bootstrapPhaseOne(prisma, ownerEnvironment({ NODE_ENV: 'production' })))
      .rejects.toThrow('BOOTSTRAP_OWNER_PASSWORD')
    await expect(bootstrapPhaseOne(prisma, ownerEnvironment({
      NODE_ENV: 'production',
      BOOTSTRAP_OWNER_PASSWORD: 'hsd1314',
    }))).rejects.toThrow('BOOTSTRAP_OWNER_PASSWORD')
    await bootstrapPhaseOne(prisma, ownerEnvironment({
      NODE_ENV: 'production',
      BOOTSTRAP_OWNER_PASSWORD: 'a-safe-production-owner-password',
    }))
    expect(await prisma.account.findUniqueOrThrow({ where: { username: '2026000001' } }))
      .toMatchObject({ adminLevel: 'OWNER', mustChangePassword: false })
  })

  it('publishes every phase-one route, cookie security, CSRF header, and stable error envelope', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/docs-json' })
    const document = response.json()
    const expectedPaths = [
      '/api/v1/health/live', '/api/v1/health/ready',
      '/api/v1/auth/login', '/api/v1/auth/session', '/api/v1/auth/change-password', '/api/v1/auth/logout', '/api/v1/auth/logout-all',
      '/api/v1/members/me', '/api/v1/public/members', '/api/v1/public/members/{publicId}', '/api/v1/public/core-members',
      '/api/v1/members/me/avatar/uploads/intents', '/api/v1/members/me/avatar/uploads/{uploadId}/complete', '/api/v1/members/me/avatar',
      '/api/v1/public/centers', '/api/v1/public/centers/{publicSlug}',
      '/api/v1/admin/members', '/api/v1/admin/members/{personId}/promote', '/api/v1/admin/organization/centers', '/api/v1/admin/accounts',
      '/api/v1/admin/organization/positions/alliance-owners/{personId}',
      '/api/v1/admin/organization/positions/alliance-owners/{personId}/revoke',
      '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}',
      '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}/revoke',
      '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{outgoingPersonId}/handover/{incomingPersonId}',
      '/api/v1/admin/organization/positions/core-members/{personId}',
      '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}',
      '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}/revoke',
    ]

    expect(response.statusCode).toBe(200)
    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(expectedPaths))
    expect(document.paths['/api/v1/auth/register']).toBeUndefined()
    expect(document.components.securitySchemes.sessionCookie).toMatchObject({ in: 'cookie', name: 'hsd_session' })
    expect(document.components.schemas.ErrorResponse.required).toEqual(expect.arrayContaining(['code', 'message', 'requestId']))

    const updateMe = document.paths['/api/v1/members/me'].patch
    expect(updateMe.security).toEqual([{ sessionCookie: [] }])
    expect(updateMe.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'header', name: 'X-CSRF-Token', required: true }),
    ]))
    expect(updateMe.responses['400']).toEqual({ $ref: '#/components/responses/ErrorResponse' })

    const successfulResponses = [
      ['get', '/api/v1/health/live', '200', 'HealthLiveResponseDto'],
      ['get', '/api/v1/health/ready', '200', 'HealthReadyResponseDto'],
      ['post', '/api/v1/auth/login', '201', 'AuthSessionResponseDto'],
      ['get', '/api/v1/auth/session', '200', 'CurrentSessionResponseDto'],
      ['post', '/api/v1/auth/change-password', '201', 'AuthSessionResponseDto'],
      ['get', '/api/v1/members/me', '200', 'MemberProfileResponseDto'],
      ['patch', '/api/v1/members/me', '200', 'MemberProfileResponseDto'],
      ['post', '/api/v1/members/me/avatar/uploads/intents', '201', 'UploadIntentResponseDto'],
      ['post', '/api/v1/members/me/avatar/uploads/{uploadId}/complete', '200', 'MemberAvatarUploadResponseDto'],
      ['delete', '/api/v1/members/me/avatar', '200', 'MemberProfileResponseDto'],
      ['get', '/api/v1/public/members', '200', 'PublicMemberListResponseDto'],
      ['get', '/api/v1/public/members/{publicId}', '200', 'PublicMemberResponseDto'],
      ['get', '/api/v1/public/core-members', '200', 'PublicMemberListResponseDto'],
      ['get', '/api/v1/public/centers', '200', 'PublicCenterListResponseDto'],
      ['get', '/api/v1/public/centers/{publicSlug}', '200', 'PublicCenterDetailResponseDto'],
      ['post', '/api/v1/admin/members', '201', 'ManagedMemberCreatedResponseDto'],
      ['get', '/api/v1/admin/members', '200', 'ManagedMemberListResponseDto'],
      ['post', '/api/v1/admin/members/{personId}/promote', '200', 'ManagedMemberResponseDto'],
      ['get', '/api/v1/admin/organization/centers', '200', 'AdminCenterListResponseDto'],
      ['get', '/api/v1/admin/accounts', '200', 'AdminAccountListResponseDto'],
      ['post', '/api/v1/admin/organization/positions/alliance-owners/{personId}', '201', 'OrganizationPositionResponseDto'],
      ['post', '/api/v1/admin/organization/positions/alliance-owners/{personId}/revoke', '200', 'OrganizationPositionResponseDto'],
      ['post', '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}', '201', 'OrganizationPositionResponseDto'],
      ['post', '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}/revoke', '200', 'OrganizationPositionResponseDto'],
      ['post', '/api/v1/admin/organization/positions/core-members/{personId}', '200', 'MembershipResponseDto'],
      ['post', '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}', '201', 'OrganizationPositionResponseDto'],
      ['post', '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}/revoke', '200', 'OrganizationPositionResponseDto'],
    ] as const
    for (const [method, path, status, schema] of successfulResponses) {
      expect(document.components.schemas[schema], `${schema} component`).toBeDefined()
      expect(document.paths[path][method].responses[status], `${method.toUpperCase()} ${path} success response`)
        .toMatchObject({
          content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } },
        })
    }
    expect(document.components.schemas.AuthSessionResponseDto.required)
      .toEqual(expect.arrayContaining(['mustChangePassword', 'csrfToken', 'expiresAt']))
    expect(document.components.schemas.MemberProfileResponseDto.properties)
      .toEqual(expect.objectContaining({ studentId: expect.any(Object), avatar: expect.any(Object), membership: expect.any(Object) }))
    expect(document.components.schemas.CreateMemberAvatarUploadIntentDto.properties.centerId)
      .toEqual(expect.objectContaining({ format: 'uuid' }))
    expect(document.components.schemas.CreateMemberAvatarUploadIntentDto.required ?? []).not.toContain('centerId')
    expect(document.components.schemas.AdminAccountResponseDto.properties)
      .toEqual(expect.objectContaining({ id: expect.any(Object), person: expect.any(Object), version: expect.any(Object) }))
    expect(document.components.schemas.AdminAccountResponseDto.properties.adminCenter)
      .toEqual(expect.objectContaining({
        nullable: true,
        allOf: [{ $ref: '#/components/schemas/AdminAccountCenterSummaryResponseDto' }],
      }))
    expect(document.components.schemas.AdminAccountCenterSummaryResponseDto.required)
      .toEqual(expect.arrayContaining(['id', 'slug', 'name', 'active']))
    expect(document.components.schemas.AdminAccountCenterSummaryResponseDto.required)
      .not.toContain('positions')
    const m23Mutations = [
      ['post', '/api/v1/admin/members/{personId}/promote'],
      ['post', '/api/v1/admin/organization/positions/alliance-owners/{personId}'],
      ['post', '/api/v1/admin/organization/positions/alliance-owners/{personId}/revoke'],
      ['post', '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}'],
      ['post', '/api/v1/admin/organization/positions/centers/{centerId}/ministers/{personId}/revoke'],
      ['post', '/api/v1/admin/organization/positions/core-members/{personId}'],
      ['post', '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}'],
      ['post', '/api/v1/admin/organization/positions/projects/{projectId}/leads/{personId}/revoke'],
    ] as const
    for (const [method, path] of m23Mutations) {
      const operation = document.paths[path][method]
      expect(operation.security, `${method.toUpperCase()} ${path} session security`).toEqual([{ sessionCookie: [] }])
      expect(operation.parameters, `${method.toUpperCase()} ${path} CSRF header`).toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'header', name: 'X-CSRF-Token', required: true }),
      ]))
    }

    for (const path of [
      '/api/v1/admin/accounts/{accountId}/grant',
      '/api/v1/admin/accounts/{accountId}/revoke',
      '/api/v1/admin/accounts/{accountId}/enable',
      '/api/v1/admin/accounts/{accountId}/disable',
      '/api/v1/admin/accounts/{accountId}/promote-owner',
      '/api/v1/admin/accounts/{accountId}/demote-owner',
      '/api/v1/admin/organization/core-members',
      '/api/v1/admin/organization/core-members/{personId}',
      '/api/v1/admin/organization/core-members/{personId}/retire',
      '/api/v1/admin/centers/{centerId}/leadership/{personId}/assign',
      '/api/v1/admin/centers/{centerId}/leadership/{personId}/revoke',
    ]) {
      const method = path.includes('/core-members/{personId}') && !path.endsWith('/retire') ? 'patch' : 'post'
      const operation = document.paths[path][method]
      expect(operation.responses['410'], `${method.toUpperCase()} ${path} deprecation response`).toBeDefined()
      expect(operation.responses['200'], `${method.toUpperCase()} ${path} must not advertise success`).toBeUndefined()
      expect(operation.responses['201'], `${method.toUpperCase()} ${path} must not advertise creation`).toBeUndefined()
    }
  })
})
