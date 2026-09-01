import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { OutboxWorker } from './outbox/outbox.worker'
import { WorkerModule } from './worker.module'

const POLL_INTERVAL_MILLISECONDS = 1_000
const UPLOAD_EXPIRY_SCAN_INTERVAL_MILLISECONDS = 30_000

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule)
  const worker = app.get(OutboxWorker)
  const workerId = `${hostname()}:${process.pid}:${randomUUID()}`
  let stopping = false
  let lastUploadExpiryScanAt = 0

  const stop = () => { stopping = true }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  // Windows cannot deliver SIGTERM to a child without terminating it. This IPC-only
  // test hook emits the same signal event so lifecycle verification exercises the
  // production shutdown handler on every supported development platform.
  if (process.env.WORKER_TEST_IPC_SIGNALS === '1' && process.send) {
    process.once('message', (message) => {
      if (message === 'SIGTERM') process.emit('SIGTERM')
    })
  }

  while (!stopping) {
    await worker.closeExpiredActivityRegistrations()
    const now = Date.now()
    if (now - lastUploadExpiryScanAt >= UPLOAD_EXPIRY_SCAN_INTERVAL_MILLISECONDS) {
      await worker.expireStaleUploads()
      lastUploadExpiryScanAt = now
    }
    const handled = await worker.processNext(workerId)
    if (!handled) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MILLISECONDS))
    }
  }
  await app.close()
}

void bootstrap()
