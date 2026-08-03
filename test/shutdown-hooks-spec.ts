import 'reflect-metadata'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'

describe('API process lifecycle', () => {
  it('registers a SIGTERM handler for graceful Nest and Prisma shutdown', async () => {
    const listenersBefore = process.listenerCount('SIGTERM')
    const app = await createApp()

    expect(process.listenerCount('SIGTERM')).toBeGreaterThan(listenersBefore)

    await app.close()
  })
})
