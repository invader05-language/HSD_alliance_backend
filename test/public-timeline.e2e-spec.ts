import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for public timeline HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

describe('public timeline HTTP API', () => {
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

  it('returns a filtered, server-paginated mixed timeline ordered by domain date', async () => {
    const center = await prisma.center.create({ data: { slug: 'timeline-center', name: 'Timeline center' } })
    const owner = await createLoginAccount(prisma, 'timeline-owner', { adminLevel: 'OWNER', studentId: '202608260001' })
    const content = await prisma.contentDocument.create({
      data: {
        centerId: center.id,
        slug: 'timeline-article',
        kind: 'ARTICLE',
        status: 'PUBLISHED',
        createdByAccountId: owner.id,
        publishedAt: new Date('2026-08-24T00:00:00.000Z'),
      },
    })
    const contentRevision = await prisma.contentRevision.create({
      data: {
        documentId: content.id,
        revisionNumber: 1,
        title: 'Timeline article',
        summary: 'Article summary',
        blocks: [{ type: 'paragraph', text: 'Article body' }],
        publishedBlocks: [{ type: 'paragraph', text: 'Article body' }],
        createdByAccountId: owner.id,
      },
    })
    await prisma.contentDocument.update({ where: { id: content.id }, data: { publishedRevisionId: contentRevision.id } })

    const activity = await prisma.activity.create({
      data: {
        centerId: center.id,
        slug: 'timeline-activity',
        status: 'PUBLISHED',
        createdByAccountId: owner.id,
        publishedAt: new Date('2026-08-23T00:00:00.000Z'),
      },
    })
    const activityRevision = await prisma.activityRevision.create({
      data: {
        activityId: activity.id,
        revisionNumber: 1,
        title: 'Timeline activity',
        type: 'Workshop',
        date: '2026-08-26',
        time: '09:00',
        location: 'Room 1',
        summary: 'Activity summary',
        content: 'Activity body',
        agenda: ['Start'],
        registrationEndAt: new Date('2026-08-27T00:00:00.000Z'),
        publicSnapshot: {
          slug: 'timeline-activity',
          title: 'Timeline activity',
          type: 'Workshop',
          date: '2026-08-26',
          time: '09:00',
          location: 'Room 1',
          summary: 'Activity summary',
          content: 'Activity body',
          agenda: ['Start'],
          registrationEndAt: '2026-08-27T00:00:00.000Z',
          cover: null,
          details: [],
        },
        createdByAccountId: owner.id,
      },
    })
    await prisma.activity.update({ where: { id: activity.id }, data: { publishedRevisionId: activityRevision.id } })

    const all = await app.inject({ method: 'GET', url: '/api/v1/public/timeline?page=1&pageSize=1' })
    expect(all.statusCode).toBe(200)
    expect(all.json()).toMatchObject({ page: 1, pageSize: 1, total: 2, items: [{ entityType: 'activity', slug: 'timeline-activity', eventAt: '2026-08-26T00:00:00.000Z' }] })
    const second = await app.inject({ method: 'GET', url: '/api/v1/public/timeline?page=2&pageSize=1' })
    expect(second.statusCode).toBe(200)
    expect(second.json()).toMatchObject({ page: 2, pageSize: 1, total: 2, items: [{ entityType: 'article', slug: 'timeline-article', eventAt: null }] })

    const articles = await app.inject({ method: 'GET', url: '/api/v1/public/timeline?page=1&pageSize=5&kind=article' })
    expect(articles.statusCode).toBe(200)
    expect(articles.json()).toMatchObject({ page: 1, pageSize: 5, total: 1, items: [{ entityType: 'article', slug: 'timeline-article', title: 'Timeline article' }] })
  })
})
