import { describe, expect, it, vi } from 'vitest'
import { OutboxWorker } from '../src/outbox/outbox.worker'

describe('outbox upload expiry cleanup', () => {
  it('marks expired uploading intents as failed and records an audit event', async () => {
    const now = new Date('2026-08-31T12:50:00.000Z')
    const tx = { upload: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) } }
    const prisma = {
      upload: { findMany: vi.fn().mockResolvedValue([{ id: 'upload-1', version: 3 }]) },
      $transaction: vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
    }
    const audit = { record: vi.fn().mockResolvedValue(undefined) }
    const worker = new OutboxWorker(prisma as never, {} as never, audit as never)

    await expect(worker.expireStaleUploads(now)).resolves.toBe(1)
    expect(tx.upload.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'upload-1', version: 3, status: 'UPLOADING', expiresAt: { lte: now } },
      data: { status: 'EXPIRED', failureCode: 'UPLOAD_INTENT_EXPIRED', version: { increment: 1 } },
    }))
    expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'upload.expired', targetId: 'upload-1' }))
  })
})
