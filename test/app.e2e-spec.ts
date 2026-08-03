import 'reflect-metadata'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'

describe('API bootstrap', () => {
  let app: NestFastifyApplication

  beforeAll(async () => {
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  afterAll(async () => {
    await app?.close()
  })

  it('exposes versioned liveness without requiring a database query', async () => {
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

  it('publishes the API contract as OpenAPI JSON', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/docs-json',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().info.title).toBe('白云HSD开发者部落 API')
  })

  it('reports ready only after a real database query succeeds', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/ready',
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      status: 'ready',
      database: 'up',
    })
  })
})
