import 'reflect-metadata'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'

describe('API startup while PostgreSQL is unavailable', () => {
  let app: NestFastifyApplication
  let originalDatabaseUrl: string | undefined

  beforeAll(async () => {
    originalDatabaseUrl = process.env.DATABASE_URL
    process.env.DATABASE_URL =
      'postgresql://should-not-leak:should-not-leak@127.0.0.1:59999/hsd?schema=public'

    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  afterAll(async () => {
    await app?.close()
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl
    }
  })

  it('keeps liveness available independently of PostgreSQL', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      status: 'ok',
      service: 'hsd-api',
    })
  })

  it('reports a non-sensitive 503 readiness response', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/ready',
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({
      status: 'unavailable',
      database: 'down',
    })
    expect(response.body).not.toContain('should-not-leak')
    expect(response.body).not.toContain('59999')
  })
})
