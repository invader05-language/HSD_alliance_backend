import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for recruitment result API tests')

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase = testDatabaseTarget.pathname === '/hsd_test'
  || testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')

process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type LoginHeaders = {
  cookie: string
  origin: string
  'x-csrf-token': string
  'x-request-id': string
}

describe('recruitment result responsible-contact HTTP API', () => {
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

  async function login(username: string): Promise<LoginHeaders> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken,
      'x-request-id': `result-contact-${username}`,
    }
  }

  async function seedResultContactContext() {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const candidate = await createLoginAccount(prisma, 'result-candidate')
    const anotherCandidate = await createLoginAccount(prisma, 'result-another-candidate')
    const ministerOne = await createLoginAccount(prisma, 'result-minister-one')
    const ministerTwo = await createLoginAccount(prisma, 'result-minister-two')
    const nonMinister = await createLoginAccount(prisma, 'result-non-minister')
    const revokedMinister = await createLoginAccount(prisma, 'result-revoked-minister')

    await prisma.person.updateMany({
      where: { id: { in: [ministerOne.person.id, ministerTwo.person.id, nonMinister.person.id, revokedMinister.person.id] } },
      data: { status: 'FORMAL_MEMBER' },
    })
    await prisma.person.update({ where: { id: ministerOne.person.id }, data: { contact: '13800000001' } })
    await prisma.person.update({ where: { id: ministerTwo.person.id }, data: { contact: '13900000002' } })
    await prisma.person.update({ where: { id: nonMinister.person.id }, data: { contact: '13700000003' } })
    await prisma.person.update({ where: { id: revokedMinister.person.id }, data: { contact: '13600000004' } })

    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Responsible contact result batch',
        startAt: new Date(Date.now() - 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        publishedAt: new Date(),
      },
    })
    const application = await prisma.recruitmentApplication.create({
      data: {
        batchId: batch.id,
        personId: candidate.person.id,
        contact: '13500000000',
        acceptsAdjustment: false,
        status: 'COMPLETED',
        batchNameSnapshot: batch.name,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: { personId: candidate.person.id },
        centerConfigurationSnapshot: [],
        preferences: {
          create: {
            rank: 'FIRST',
            centerId: center.id,
            centerSnapshot: { id: center.id, slug: center.slug, name: center.name },
          },
        },
      },
    })
    const result = await prisma.recruitmentFinalResult.create({
      data: {
        batchId: batch.id,
        applicationId: application.id,
        personId: candidate.person.id,
        decision: 'ADMITTED',
        finalCenterId: center.id,
        admissionSource: 'FIRST_CHOICE',
        publishedAt: new Date(),
      },
    })

    const appoint = (personId: string, appointedByAccountId: string, revokedAt?: Date) => prisma.organizationPosition.create({
      data: {
        personId,
        type: 'CENTER_MINISTER',
        centerId: center.id,
        appointedByAccountId,
        ...(revokedAt ? { revokedAt, revokedByAccountId: appointedByAccountId } : {}),
      },
    })
    await appoint(ministerOne.person.id, candidate.id)
    await appoint(ministerTwo.person.id, candidate.id)
    await appoint(revokedMinister.person.id, candidate.id, new Date())

    return {
      candidate,
      anotherCandidate,
      ministerOne,
      ministerTwo,
      nonMinister,
      revokedMinister,
      result,
      candidateHeaders: await login(candidate.username),
      anotherCandidateHeaders: await login(anotherCandidate.username),
    }
  }

  it('returns the complete contact only to the member who owns the published result', async () => {
    const context = await seedResultContactContext()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.ministerOne.person.id}`,
      headers: context.candidateHeaders,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ personId: context.ministerOne.person.id, contact: '13800000001' })
  })

  it('does not reveal another member published-result contact', async () => {
    const context = await seedResultContactContext()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.ministerOne.person.id}`,
      headers: context.anotherCandidateHeaders,
    })

    expect(response.statusCode).toBe(404)
    expect(response.json().code).toBe('RECRUITMENT_RESULT_NOT_FOUND')
    expect(response.body).not.toContain('13800000001')
  })

  it('does not return a complete contact for a non-minister or revoked minister', async () => {
    const context = await seedResultContactContext()

    const nonMinister = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.nonMinister.person.id}`,
      headers: context.candidateHeaders,
    })
    const revokedMinister = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.revokedMinister.person.id}`,
      headers: context.candidateHeaders,
    })

    for (const response of [nonMinister, revokedMinister]) {
      expect(response.statusCode).toBe(404)
      expect(response.json().code).toBe('RESPONSIBLE_CONTACT_NOT_FOUND')
    }
    expect(nonMinister.body).not.toContain('13700000003')
    expect(revokedMinister.body).not.toContain('13600000004')
  })

  it('lists every active minister with redacted contacts and excludes revoked ministers', async () => {
    const context = await seedResultContactContext()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/recruitment/results/me',
      headers: context.candidateHeaders,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      items: [{
        id: context.result.id,
        responsibleContacts: [
          { personId: context.ministerOne.person.id, name: context.ministerOne.person.name, position: 'CENTER_MINISTER', displayContact: '138 **** 0001' },
          { personId: context.ministerTwo.person.id, name: context.ministerTwo.person.name, position: 'CENTER_MINISTER', displayContact: '139 **** 0002' },
        ],
      }],
    })
    expect(response.body).not.toContain('13800000001')
    expect(response.body).not.toContain('13900000002')
    expect(response.body).not.toContain(context.revokedMinister.person.id)
  })

  it('excludes empty, test-only, and malformed minister contacts from the projection', async () => {
    const context = await seedResultContactContext()
    await prisma.person.update({ where: { id: context.ministerOne.person.id }, data: { contact: '' } })
    await prisma.person.update({ where: { id: context.ministerTwo.person.id }, data: { contact: 'qa-center-admin@invalid.example' } })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/recruitment/results/me',
      headers: context.candidateHeaders,
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().items[0].responsibleContacts).toEqual([])
    const complete = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.ministerTwo.person.id}`,
      headers: context.candidateHeaders,
    })
    expect(complete.statusCode).toBe(404)
    expect(complete.json().code).toBe('RESPONSIBLE_CONTACT_NOT_FOUND')
  })

  it('requires an authenticated session before any result contact read', async () => {
    const context = await seedResultContactContext()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/results/me/${context.result.id}/responsible-contacts/${context.ministerOne.person.id}`,
    })

    expect(response.statusCode).toBe(401)
    expect(response.json().code).toBe('UNAUTHENTICATED')
  })
})
