import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { AppModule } from './app.module'
import { OutboxWorker } from './outbox/outbox.worker'

const POLL_INTERVAL_MILLISECONDS = 1_000

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule)
  const worker = app.get(OutboxWorker)
  const workerId = `${hostname()}:${process.pid}:${randomUUID()}`
  let stopping = false

  const stop = () => { stopping = true }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  while (!stopping) {
    const handled = await worker.processNext(workerId)
    if (!handled) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MILLISECONDS))
    }
  }
  await app.close()
}

void bootstrap()
