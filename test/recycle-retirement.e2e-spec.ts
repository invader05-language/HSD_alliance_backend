import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'

describe('retired recycle-bin product surface', () => {
  let app: NestFastifyApplication

  beforeAll(async () => {
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  afterAll(async () => {
    await app?.close()
  })

  it('does not register the retired recycle-bin API routes', async () => {
    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin' }),
      app.inject({ method: 'POST', url: '/api/v1/admin/recycle-bin/honors/retired' }),
      app.inject({ method: 'POST', url: '/api/v1/admin/recycle-bin/honors/retired/restore' }),
      app.inject({ method: 'DELETE', url: '/api/v1/admin/recycle-bin/honors/retired' }),
    ])

    expect(responses.map((response) => response.statusCode)).toEqual([404, 404, 404, 404])
  })

  it('does not expose recycle-bin paths or tags through OpenAPI', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/docs-json' })
    const document = response.json()

    expect(response.statusCode).toBe(200)
    expect(Object.keys(document.paths).some((path: string) => path.includes('/admin/recycle-bin'))).toBe(false)
    expect(document.tags ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Recycle' })]))
  })

  it('keeps soft-delete persistence on Honor while removing only the recycle product surface', () => {
    const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8')

    expect(schema).toMatch(/deletedAt\s+DateTime\?\s+@map\("deleted_at"\)/)
    expect(schema).toMatch(/deletedByAccountId\s+String\?\s+@map\("deleted_by_account_id"\)/)
    expect(schema).toMatch(/@@index\(\[deletedAt, centerId\]\)/)
  })

  it('does not import the retired module into AppModule', () => {
    const appModule = readFileSync(resolve(process.cwd(), 'src/app.module.ts'), 'utf8')

    expect(appModule).not.toMatch(/RecycleModule|\.\/recycle\//)
    expect(appModule).toMatch(/HonorsModule/)
  })
})
