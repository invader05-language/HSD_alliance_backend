import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for import HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('preparatory member CSV import HTTP API', () => {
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

  it('dry-runs and commits validated preliminary accounts with duplicate safety, per-row results and no credential data', async () => {
    const owner = await createLoginAccount(prisma, 'import-owner', { adminLevel: 'OWNER', studentId: '2026004200' })
    await createLoginAccount(prisma, 'existing-import-account', { studentId: '2026004202' })
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: owner.username, password: 'safe-password' },
    })
    expect(login.statusCode).toBe(201)
    const headers = {
      cookie: authCookies(login.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': login.json().csrfToken as string,
      'x-request-id': 'preparatory-import-1',
    }
    const csv = [
      'studentId,name,grade,className',
      '2026004201,张同学,2026,软件工程 1 班',
      '2026004202,已有同学,2026,软件工程 2 班',
      'invalid-id,李同学,2026,软件工程 3 班',
      '2026004201,重复同学,2026,软件工程 4 班',
    ].join('\n')

    const dryRun = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/imports/preparatory-members/dry-run',
      headers,
      payload: { csv },
    })
    expect(dryRun.statusCode).toBe(200)
    expect(dryRun.json()).toMatchObject({
      mode: 'dry-run',
      totalRows: 4,
      readyRows: 1,
      createdRows: 0,
      duplicateRows: 2,
      invalidRows: 1,
      rows: [
        { rowNumber: 2, studentId: '2026004201', status: 'ready' },
        { rowNumber: 3, studentId: '2026004202', status: 'duplicate', code: 'STUDENT_ID_ALREADY_EXISTS' },
        { rowNumber: 4, studentId: 'invalid-id', status: 'invalid', code: 'INVALID_STUDENT_ID' },
        { rowNumber: 5, studentId: '2026004201', status: 'duplicate', code: 'DUPLICATE_STUDENT_ID_IN_FILE' },
      ],
    })
    expect(await prisma.person.findUnique({ where: { studentId: '2026004201' } })).toBeNull()

    const committed = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/imports/preparatory-members/commit',
      headers,
      payload: { csv },
    })
    expect(committed.statusCode).toBe(201)
    expect(committed.json()).toMatchObject({
      mode: 'commit',
      totalRows: 4,
      readyRows: 0,
      createdRows: 1,
      duplicateRows: 2,
      invalidRows: 1,
      rows: expect.arrayContaining([
        expect.objectContaining({ rowNumber: 2, studentId: '2026004201', status: 'created' }),
        expect.objectContaining({ rowNumber: 3, status: 'duplicate' }),
        expect.objectContaining({ rowNumber: 4, status: 'invalid' }),
      ]),
    })
    expect(committed.body).not.toContain('hsd1314')
    expect(committed.body).not.toContain('passwordHash')
    expect(committed.body).not.toContain('csrfToken')
    expect(committed.body).not.toContain('session')
    expect(await prisma.person.findUniqueOrThrow({ where: { studentId: '2026004201' }, include: { membership: true } }))
      .toMatchObject({ name: '张同学', status: 'PREPARATORY', membership: null })
    expect(await prisma.account.findUniqueOrThrow({ where: { username: '2026004201' } }))
      .toMatchObject({ mustChangePassword: true })
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { action: 'member.imported' } }))
      .toMatchObject({ actorAccountId: owner.id, targetType: 'person' })

    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/imports/preparatory-members/commit',
      headers: { ...headers, 'x-request-id': 'preparatory-import-replay' },
      payload: { csv },
    })
    expect(replay.statusCode).toBe(201)
    expect(replay.json()).toMatchObject({ createdRows: 0, duplicateRows: 3, invalidRows: 1 })
  })

  it('marks rows with missing or extra cells invalid instead of discarding unrecognized CSV values', async () => {
    const owner = await createLoginAccount(prisma, 'import-column-owner', { adminLevel: 'OWNER', studentId: '2026004300' })
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: owner.username, password: 'safe-password' },
    })
    expect(login.statusCode).toBe(201)
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/imports/preparatory-members/dry-run',
      headers: {
        cookie: authCookies(login.headers['set-cookie']),
        origin: testOrigin,
        'x-csrf-token': login.json().csrfToken as string,
        'x-request-id': 'preparatory-import-column-count',
      },
      payload: {
        csv: [
          'studentId,name,grade,className',
          '2026004301,Student A,2026,Class A,unexpected',
          '2026004302,Student B,2026',
        ].join('\r\n'),
      },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      totalRows: 2,
      readyRows: 0,
      invalidRows: 2,
      rows: [
        { rowNumber: 2, studentId: '2026004301', status: 'invalid', code: 'CSV_COLUMN_COUNT_INVALID' },
        { rowNumber: 3, studentId: '2026004302', status: 'invalid', code: 'CSV_COLUMN_COUNT_INVALID' },
      ],
    })
  })

  it('rejects replacement characters before creating any preparatory account', async () => {
    const owner = await createLoginAccount(prisma, 'import-encoding-owner', { adminLevel: 'OWNER', studentId: '2026004303' })
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: owner.username, password: 'safe-password' },
    })
    expect(login.statusCode).toBe(201)
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/imports/preparatory-members/dry-run',
      headers: {
        cookie: authCookies(login.headers['set-cookie']),
        origin: testOrigin,
        'x-csrf-token': login.json().csrfToken as string,
        'x-request-id': 'preparatory-import-encoding',
      },
      payload: {
        csv: [
          'studentId,name,grade,className',
          '2026004304,张�同学,2026,软件工程 1 班',
        ].join('\n'),
      },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json()).toMatchObject({ code: 'CSV_TEXT_ENCODING_INVALID' })
    expect(await prisma.person.findUnique({ where: { studentId: '2026004304' } })).toBeNull()
  })
})
