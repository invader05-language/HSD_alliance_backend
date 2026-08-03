import { describe, expect, it } from 'vitest'
import { HealthService } from '../src/health/health.service'
import type { PrismaService } from '../src/prisma/prisma.service'

describe('HealthService', () => {
  it('returns a non-sensitive 503 when the database query fails', async () => {
    const unavailableDatabase = {
      $queryRaw: async () => {
        throw new Error('database credentials and host details')
      },
    } as unknown as PrismaService
    const service = new HealthService(unavailableDatabase)

    await expect(service.readiness()).rejects.toMatchObject({
      status: 503,
      response: {
        status: 'unavailable',
        database: 'down',
      },
    })
  })
})
