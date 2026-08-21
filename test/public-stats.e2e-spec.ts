import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}
process.env.DATABASE_URL = testDatabaseUrl
process.env.NODE_ENV = 'test'

describe('public homepage statistics API', () => {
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

  it('returns counts from the same public projections used by the homepage', async () => {
    const center = await prisma.center.create({ data: { slug: 'homepage-stats', name: 'Homepage stats center', active: true } })
    await prisma.center.create({ data: { slug: 'homepage-stats-inactive', name: 'Inactive stats center', active: false } })

    for (let index = 0; index < 3; index += 1) {
      const person = await prisma.person.create({
        data: {
          studentId: `homepage-stats-member-${index}`,
          name: `Homepage member ${index}`,
          grade: '2026',
          className: 'Software 1',
          status: 'FORMAL_MEMBER',
          // Formal-member publication is authoritative; the retired opt-in flag
          // must not remove a valid active projection from public statistics.
          publicProfileEnabled: index !== 0,
        },
      })
      const membership = await prisma.centerMembership.create({ data: { personId: person.id, centerId: center.id, source: 'DIRECT_ENTRY', duty: index < 2 ? 'CORE' : 'REGULAR' } })
      await prisma.publicMemberProjection.create({ data: { personId: person.id, membershipId: membership.id, centerId: center.id, publishedAt: new Date() } })
    }

    const ownerPerson = await prisma.person.create({ data: { studentId: 'homepage-stats-owner', name: 'Stats owner', grade: '2026', className: 'Software 1', status: 'FORMAL_MEMBER' } })
    const owner = await prisma.account.create({ data: { personId: ownerPerson.id, username: 'homepage-stats-owner', passwordHash: 'test-only-hash', adminLevel: 'OWNER', mustChangePassword: false } })
    for (let index = 0; index < 2; index += 1) {
      const project = await prisma.project.create({ data: { centerId: center.id, slug: `homepage-stats-project-${index}`, status: 'PUBLISHED', publishedAt: new Date(), createdByAccountId: owner.id } })
      const revision = await prisma.projectRevision.create({
        data: {
          projectId: project.id,
          revisionNumber: 1,
          title: `Published project ${index}`,
          category: 'AI_APPLICATION',
          year: '2026',
          description: 'Public description',
          achievement: 'Achievement',
          projectStage: 'Pilot',
          challenge: 'Challenge',
          solution: 'Solution',
          createdByAccountId: owner.id,
          publicSnapshot: {},
        },
      })
      await prisma.project.update({ where: { id: project.id }, data: { publishedRevisionId: revision.id } })
    }

    const response = await app.inject({ method: 'GET', url: '/api/v1/public/homepage/stats' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ formalMembers: 3, coreMembers: 2, activeCenters: 1, publishedProjects: 2 })
  })
})
