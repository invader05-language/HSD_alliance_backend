import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import { spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RECRUITMENT_AUTOMATION_ACTOR_ID } from '../src/outbox/outbox.worker'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
let worker: ChildProcess | undefined

const waitFor = async <T>(read: () => Promise<T | null>, label: string): Promise<T> => {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const waitForExit = (child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => new Promise((resolveExit, rejectExit) => {
  const timeout = setTimeout(() => rejectExit(new Error('Worker did not exit after SIGTERM')), 10_000)
  child.once('exit', (code, signal) => {
    clearTimeout(timeout)
    resolveExit({ code, signal })
  })
})

describe('worker process lifecycle', () => {
  beforeAll(async () => {
    await prisma.$connect()
    await resetDatabase(prisma)
    const person = await prisma.person.create({ data: {
      studentId: 'worker-lifecycle-system', name: 'Worker Lifecycle System', grade: 'test', className: 'test', status: 'FORMAL_MEMBER',
    } })
    await prisma.account.create({ data: {
      id: RECRUITMENT_AUTOMATION_ACTOR_ID, personId: person.id, username: 'worker-lifecycle-system', passwordHash: 'test-only-hash', adminLevel: 'OWNER', mustChangePassword: false,
    } })
    const center = await prisma.center.create({ data: { slug: 'worker-lifecycle', name: 'Worker Lifecycle' } })
    const activity = await prisma.activity.create({ data: {
      centerId: center.id, slug: 'worker-lifecycle-event', status: 'PUBLISHED', version: 1, registrationOpen: true,
      createdByAccountId: RECRUITMENT_AUTOMATION_ACTOR_ID, publishedAt: new Date(),
    } })
    const revision = await prisma.activityRevision.create({ data: {
      activityId: activity.id, revisionNumber: 1, title: 'Worker Lifecycle Event', type: 'workshop', date: '2040-01-01', time: '19:00-20:00', location: 'Test', summary: 'Test', content: 'Test', agenda: [],
      registrationEndAt: new Date('2040-01-02T00:00:00.000Z'), publicSnapshot: {}, createdByAccountId: RECRUITMENT_AUTOMATION_ACTOR_ID,
    } })
    await prisma.activity.update({ where: { id: activity.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
    await prisma.outboxEvent.create({ data: {
      sourceDomain: 'activity', sourceId: activity.id, eventType: 'activity.registration.opened', sourceVersion: activity.version,
      payload: { title: 'Worker Lifecycle Event', slug: activity.slug, route: `/activities/${activity.slug}` }, requestId: 'worker-lifecycle', availableAt: new Date(0),
    } })
  })

  afterAll(async () => {
    if (worker && !worker.killed) worker.kill('SIGTERM')
    await prisma.$disconnect()
  })

  it('polls once, processes an outbox event exactly once, and exits cleanly on SIGTERM', async () => {
    worker = spawn(process.execPath, [resolve('dist', 'worker-main.js')], {
      env: { ...process.env, DATABASE_URL: testDatabaseUrl, WORKER_TEST_IPC_SIGNALS: '1' }, cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true,
    })
    let workerOutput = ''
    worker.stdout?.on('data', (chunk) => { workerOutput += chunk })
    worker.stderr?.on('data', (chunk) => { workerOutput += chunk })

    let event
    try {
      event = await waitFor(async () => {
        const candidate = await prisma.outboxEvent.findFirst()
        return candidate?.processedAt ? candidate : null
      }, 'worker outbox processing')
    } catch (error) {
      const observed = await prisma.outboxEvent.findFirst()
      throw new Error(`${error instanceof Error ? error.message : error}\nObserved event: ${JSON.stringify(observed)}\nWorker output:\n${workerOutput}`)
    }
    expect(event.attempts).toBe(1)
    expect(await prisma.automationReceipt.count({ where: { eventId: event.id } })).toBe(1)
    expect(await prisma.contentDocument.count()).toBe(1)

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_200))
    const replayCheck = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })
    expect(replayCheck.attempts).toBe(1)
    expect(await prisma.automationReceipt.count({ where: { eventId: event.id } })).toBe(1)

    const exited = waitForExit(worker)
    worker.send('SIGTERM')
    await expect(exited).resolves.toEqual({ code: 0, signal: null })
    expect(workerOutput).not.toMatch(/error/i)
  }, 45_000)
})
