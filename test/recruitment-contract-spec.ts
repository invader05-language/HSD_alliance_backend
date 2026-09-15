import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for recruitment contract tests')
const testDatabaseTarget = new URL(testDatabaseUrl)
if (testDatabaseTarget.pathname !== '/hsd_test' && testDatabaseTarget.searchParams.get('schema') !== 'hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')
}

process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type LoginHeaders = {
  cookie: string
  origin: string
  'x-csrf-token': string
  'x-request-id': string
}

type JsonMethod = 'get' | 'post' | 'patch'

const jsonScalarOrArraySchema = {
  oneOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { nullable: true, enum: [null] },
    {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
          { nullable: true, enum: [null] },
        ],
      },
    },
  ],
} as const

describe('Phase 2 recruitment OpenAPI contract', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string): Promise<LoginHeaders> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken,
      'x-request-id': `contract-${username}`,
    }
  }

  function resolveSchema(document: OpenAPIObject, schema: SchemaObject | { $ref: string }): SchemaObject {
    if ('$ref' in schema) {
      const name = schema.$ref.split('/').at(-1)!
      const resolved = document.components?.schemas?.[name]
      expect(resolved, `schema ${name}`).toBeDefined()
      expect(typeof resolved).not.toBe('string')
      return resolved as SchemaObject
    }
    return schema
  }

  function expectLiveShape(document: OpenAPIObject, value: unknown, input: SchemaObject | { $ref: string }, path = '$'): void {
    const schema = resolveSchema(document, input)
    if (schema.oneOf || schema.anyOf) {
      const alternatives = (schema.oneOf ?? schema.anyOf) as Array<SchemaObject | { $ref: string }>
      const candidates = alternatives.filter((alternative) => schemaAcceptsValueKind(document, alternative, value))
      expect(candidates.length, `${path} matches an OpenAPI union branch`).toBeGreaterThan(0)
      expectLiveShape(document, value, candidates[0], path)
      return
    }
    if (value === null) {
      expect(schema.nullable || schema.type === 'null', `${path} permits null`).toBeTruthy()
      return
    }
    if (schema.enum) expect(schema.enum, `${path} enum`).toContain(value)
    const objectContract = collectObjectContract(document, schema)
    if (objectContract) {
      expect(value, path).toBeTypeOf('object')
      expect(Array.isArray(value), path).toBe(false)
      const record = value as Record<string, unknown>
      for (const key of objectContract.required) expect(record, `${path}.${key}`).toHaveProperty(key)
      const undocumented = Object.keys(record).filter((key) => !(key in objectContract.properties))
      expect(undocumented, `${path} contains undocumented live response keys`).toEqual([])
      for (const [key, property] of Object.entries(objectContract.properties)) {
        if (record[key] !== undefined) expectLiveShape(document, record[key], property as SchemaObject, `${path}.${key}`)
      }
      return
    }
    for (const part of schema.allOf ?? []) expectLiveShape(document, value, part as SchemaObject, path)
    if (schema.type === 'array') {
      expect(Array.isArray(value), path).toBe(true)
      for (const [index, item] of (value as unknown[]).entries()) {
        expectLiveShape(document, item, schema.items as SchemaObject, `${path}[${index}]`)
      }
      return
    }
    if (schema.type === 'integer' || schema.type === 'number') expect(value, path).toBeTypeOf('number')
    if (schema.type === 'boolean') expect(value, path).toBeTypeOf('boolean')
    if (schema.type === 'string') expect(value, path).toBeTypeOf('string')
  }

  function schemaAcceptsValueKind(
    document: OpenAPIObject,
    input: SchemaObject | { $ref: string },
    value: unknown,
  ): boolean {
    const schema = resolveSchema(document, input)
    if (schema.enum && !schema.enum.includes(value)) return false
    if (value === null) return schema.nullable === true || schema.type === 'null'
    if (Array.isArray(value)) return schema.type === 'array'
    if (typeof value === 'string') return schema.type === 'string'
    if (typeof value === 'boolean') return schema.type === 'boolean'
    if (typeof value === 'number') {
      return schema.type === 'number' || (schema.type === 'integer' && Number.isInteger(value))
    }
    return typeof value === 'object'
      && (schema.type === 'object' || schema.properties !== undefined || schema.allOf !== undefined)
  }

  function collectObjectContract(
    document: OpenAPIObject,
    input: SchemaObject | { $ref: string },
  ): { properties: Record<string, SchemaObject | { $ref: string }>; required: string[] } | undefined {
    const schema = resolveSchema(document, input)
    const properties = { ...(schema.properties ?? {}) } as Record<string, SchemaObject | { $ref: string }>
    const required = new Set(schema.required ?? [])
    let isObject = schema.type === 'object' || schema.properties !== undefined
    for (const part of schema.allOf ?? []) {
      const nested = collectObjectContract(document, part as SchemaObject | { $ref: string })
      if (!nested) continue
      isObject = true
      Object.assign(properties, nested.properties)
      for (const key of nested.required) required.add(key)
    }
    return isObject ? { properties, required: [...required] } : undefined
  }

  it('rejects live response keys that have no documented schema property', () => {
    const document = {
      openapi: '3.0.0',
      info: { title: 'contract probe', version: '1' },
      paths: {},
      components: {
        schemas: {
          ContractProbe: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' } },
          },
        },
      },
    } as OpenAPIObject

    expect(() => expectLiveShape(
      document,
      { id: 'documented', missingDecorator: 'must fail' },
      { $ref: '#/components/schemas/ContractProbe' },
    )).toThrow(/missingDecorator/)
  })

  it('documents every Phase 2 route, complete success schemas, cookie security, CSRF and errors', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json() as OpenAPIObject
    const successfulResponses = [
      ['get', '/api/v1/admin/audit-events', '200', 'SafeAuditEventListDto'],
      ['get', '/api/v1/recruitment/current', '200', 'PublicRecruitmentBatchEnvelopeDto'],
      ['get', '/api/v1/recruitment/upcoming', '200', 'PublicRecruitmentBatchEnvelopeDto'],
      ['get', '/api/v1/recruitment/batches/{batchId}/my-application', '200', 'MyRecruitmentApplicationEnvelopeDto'],
      ['post', '/api/v1/recruitment/batches/{batchId}/applications', '201', 'MyRecruitmentApplicationResponseDto'],
      ['patch', '/api/v1/recruitment/batches/{batchId}/applications/{applicationId}', '200', 'MyRecruitmentApplicationResponseDto'],
      ['post', '/api/v1/recruitment/batches/{batchId}/applications/{applicationId}/withdraw', '200', 'MyRecruitmentApplicationResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches', '201', 'AdminRecruitmentBatchDto'],
      ['get', '/api/v1/admin/recruitment/batches', '200', 'AdminRecruitmentBatchListDto'],
      ['get', '/api/v1/admin/recruitment/batches/{batchId}', '200', 'AdminRecruitmentBatchDto'],
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/lifecycle-events', '200', 'RecruitmentBatchLifecycleEventListDto'],
      ['patch', '/api/v1/admin/recruitment/batches/{batchId}', '200', 'AdminRecruitmentBatchDto'],
      ...['publish', 'open-now', 'pause', 'resume', 'close', 'reopen'].map((command) =>
        ['post', `/api/v1/admin/recruitment/batches/{batchId}/${command}`, '200', 'AdminRecruitmentBatchDto']),
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/archive', '200', 'AdminRecruitmentBatchDto'],
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/applications', '200', 'AdminRecruitmentApplicationListDto'],
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/applications/{applicationId}', '200', 'AdminRecruitmentApplicationDto'],
    ] as string[][]

    for (const [method, path, status, schemaName] of successfulResponses) {
      const operation = document.paths[path]?.[method as JsonMethod]
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined()
      expect(document.components?.schemas?.[schemaName], `${schemaName} component`).toBeDefined()
      expect(operation?.responses?.[status]).toMatchObject({
        content: { 'application/json': { schema: { $ref: `#/components/schemas/${schemaName}` } } },
      })
      expect(operation?.responses?.['400']).toEqual({ $ref: '#/components/responses/ErrorResponse' })
    }

    const csv = document.paths['/api/v1/admin/recruitment/batches/{batchId}/applications/export.csv']?.get
    expect(csv?.responses?.['200']).toMatchObject({
      content: { 'text/csv': { schema: { type: 'string' } } },
    })
    expect(document.components?.securitySchemes?.sessionCookie)
      .toMatchObject({ type: 'apiKey', in: 'cookie', name: 'hsd_session' })
    expect(document.components?.schemas?.ErrorResponse).toMatchObject({
      required: expect.arrayContaining(['code', 'message', 'requestId']),
      properties: { fieldErrors: expect.any(Object) },
    })
    expect(document.components?.schemas?.AdminRecruitmentApplicationDto).toMatchObject({
      required: expect.arrayContaining(['id', 'batchId', 'contact', 'applicantProfileSnapshot', 'preferences', 'submittedAt']),
      properties: {
        baizeDirection: expect.objectContaining({ type: 'string' }),
        applicantProfileSnapshot: { $ref: '#/components/schemas/RecruitmentApplicantSnapshotDto' },
        preferences: { type: 'array' },
      },
    })
    expect(document.components?.schemas?.AdminRecruitmentApplicationDto?.properties)
      .not.toHaveProperty('baizeDirectionLabel')
    const safeAuditEventSchema = document.components?.schemas?.SafeAuditEventDto as SchemaObject
    const lifecycleSnapshotSchema = document.components?.schemas?.RecruitmentBatchLifecycleSnapshotDto as SchemaObject
    const lifecycleEventSchema = document.components?.schemas?.RecruitmentBatchLifecycleEventDto as SchemaObject
    expect(Object.keys(safeAuditEventSchema.properties ?? {}).sort()).toEqual([
      'action', 'actor', 'after', 'before', 'createdAt', 'id', 'reason', 'target',
    ])
    for (const field of ['before', 'after'] as const) {
      const snapshot = safeAuditEventSchema.properties?.[field] as SchemaObject
      expect(snapshot).toMatchObject({ type: 'object', nullable: true })
      expect(snapshot.additionalProperties).not.toBe(true)
      expect(snapshot.additionalProperties).toEqual(jsonScalarOrArraySchema)
    }
    const lifecycleSnapshotKeys = [
      'name', 'startAt', 'endAt', 'timezone', 'lifecycleStatus', 'manualOverride', 'version',
      'openCenterIds', 'responsibleAccountIds',
    ]
    expect(Object.keys(lifecycleSnapshotSchema.properties ?? {}).sort()).toEqual([...lifecycleSnapshotKeys].sort())
    expect(lifecycleSnapshotSchema.additionalProperties).toBe(false)
    for (const key of lifecycleSnapshotKeys) {
      expect(lifecycleSnapshotSchema.properties?.[key], key).toEqual(jsonScalarOrArraySchema)
    }
    expect(lifecycleEventSchema.properties?.action).toMatchObject({
      enum: [
        'recruitment.batch.created', 'recruitment.batch.updated', 'recruitment.batch.published',
        'recruitment.batch.opened', 'recruitment.batch.paused', 'recruitment.batch.resumed',
        'recruitment.batch.closed', 'recruitment.batch.reopened', 'recruitment.batch.archived',
      ],
    })
    const archiveRequestBody = document.paths['/api/v1/admin/recruitment/batches/{batchId}/archive']?.post?.requestBody as {
      content?: { 'application/json'?: { schema?: SchemaObject } }
    }
    expect(archiveRequestBody.content?.['application/json']?.schema).toEqual({
      type: 'object',
      additionalProperties: false,
      required: ['expectedVersion', 'confirmed'],
      properties: {
        expectedVersion: { type: 'integer', minimum: 1 },
        confirmed: { type: 'boolean', enum: [true] },
        reason: { type: 'string', minLength: 1, maxLength: 500 },
      },
    })
    const rosterParameters = document.paths['/api/v1/admin/recruitment/batches/{batchId}/applications']?.get?.parameters
    expect(rosterParameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'page', schema: expect.objectContaining({ maximum: 100000 }) }),
      expect.objectContaining({ name: 'pageSize', schema: expect.objectContaining({ maximum: 100 }) }),
    ]))

    const publicKeys = new Set([
      'GET /api/v1/recruitment/current',
      'GET /api/v1/recruitment/upcoming',
    ])
    const csrfKeys = new Set([
      'POST /api/v1/recruitment/batches/{batchId}/applications',
      'PATCH /api/v1/recruitment/batches/{batchId}/applications/{applicationId}',
      'POST /api/v1/recruitment/batches/{batchId}/applications/{applicationId}/withdraw',
      'POST /api/v1/admin/recruitment/batches',
      'PATCH /api/v1/admin/recruitment/batches/{batchId}',
      ...['publish', 'open-now', 'pause', 'resume', 'close', 'reopen', 'archive']
        .map((command) => `POST /api/v1/admin/recruitment/batches/{batchId}/${command}`),
    ])
    for (const [method, path] of [
      ...successfulResponses.map(([method, path]) => [method, path]),
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/applications/export.csv'],
    ]) {
      const operation = document.paths[path]?.[method as JsonMethod]
      const key = `${method.toUpperCase()} ${path}`
      if (!publicKeys.has(key)) expect(operation?.security).toEqual([{ sessionCookie: [] }])
      if (csrfKeys.has(key)) {
        expect(operation?.parameters).toEqual(expect.arrayContaining([
          expect.objectContaining({ in: 'header', name: 'X-CSRF-Token', required: true }),
        ]))
      }
    }
    for (const [path, method] of [
      ['/api/v1/admin/audit-events', 'get'],
      ['/api/v1/admin/recruitment/batches/{batchId}/lifecycle-events', 'get'],
    ] as const) {
      expect(document.paths[path]?.[method]?.parameters ?? []).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'header', name: 'X-CSRF-Token' }),
      ]))
    }
  })

  it('keeps every Phase 2 live JSON success response conformant with its documented schema', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体' } })
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: '白泽' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: '拓维策划' } })
    const owner = await createLoginAccount(prisma, 'contract-owner', { adminLevel: 'OWNER' })
    const member = await createLoginAccount(prisma, 'contract-applicant')
    const ownerHeaders = await login(owner.username)
    const memberHeaders = await login(member.username)
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json() as OpenAPIObject
    const live: Array<{ method: JsonMethod; path: string; status: string; body: unknown }> = []

    const capture = async (
      method: 'GET' | 'POST' | 'PATCH',
      url: string,
      path: string,
      status: string,
      options: { headers?: Record<string, string>; payload?: Record<string, unknown> } = {},
    ) => {
      const response = await app.inject({ method, url, ...options })
      expect(response.statusCode, `${method} ${url}`).toBe(Number(status))
      live.push({ method: method.toLowerCase() as JsonMethod, path, status, body: response.json() })
      return response
    }

    const created = await capture('POST', '/api/v1/admin/recruitment/batches', '/api/v1/admin/recruitment/batches', '201', {
      headers: ownerHeaders,
      payload: {
        name: 'Contract recruitment',
        startAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
        endAt: new Date(Date.now() + 48 * 60 * 60 * 1_000).toISOString(),
        timezone: 'Asia/Shanghai',
        openCenterIds: [media.id, baize.id, planning.id],
        responsibleAccountIds: [],
      },
    })
    const batchId = created.json().id as string
    const interviewSlot = await prisma.recruitmentInterviewSlot.create({
      data: {
        batchId,
        startAt: new Date(Date.now() + 72 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 73 * 60 * 60 * 1_000),
        capacity: null,
      },
    })
    await capture('GET', '/api/v1/admin/recruitment/batches', '/api/v1/admin/recruitment/batches', '200', {
      headers: { cookie: ownerHeaders.cookie },
    })
    await capture('GET', `/api/v1/admin/recruitment/batches/${batchId}`, '/api/v1/admin/recruitment/batches/{batchId}', '200', {
      headers: { cookie: ownerHeaders.cookie },
    })
    await capture(
      'GET',
      `/api/v1/admin/recruitment/batches/${batchId}/lifecycle-events`,
      '/api/v1/admin/recruitment/batches/{batchId}/lifecycle-events',
      '200',
      { headers: { cookie: ownerHeaders.cookie } },
    )
    await capture('PATCH', `/api/v1/admin/recruitment/batches/${batchId}`, '/api/v1/admin/recruitment/batches/{batchId}', '200', {
      headers: ownerHeaders,
      payload: { expectedVersion: 1, name: 'Contract recruitment updated' },
    })
    const commands = [
      ['publish', { expectedVersion: 2 }],
      ['open-now', { expectedVersion: 3, confirmed: true }],
      ['pause', { expectedVersion: 4 }],
      ['resume', { expectedVersion: 5 }],
      ['close', { expectedVersion: 6, confirmed: true }],
      ['reopen', { expectedVersion: 7, confirmed: true }],
    ] as const
    for (const [command, payload] of commands) {
      await capture(
        'POST',
        `/api/v1/admin/recruitment/batches/${batchId}/${command}`,
        `/api/v1/admin/recruitment/batches/{batchId}/${command}`,
        '200',
        { headers: ownerHeaders, payload },
      )
    }

    await capture('GET', '/api/v1/recruitment/current', '/api/v1/recruitment/current', '200')
    await capture('GET', '/api/v1/recruitment/upcoming', '/api/v1/recruitment/upcoming', '200')
    const submitted = await capture(
      'POST',
      `/api/v1/recruitment/batches/${batchId}/applications`,
      '/api/v1/recruitment/batches/{batchId}/applications',
      '201',
      {
        headers: memberHeaders,
        payload: {
          contact: '13800000000',
          preferences: [{ centerId: media.id, rank: 1 }, { centerId: baize.id, rank: 2 }],
          baizeDirection: 'BACKEND_ARCHITECTURE',
          acceptsAdjustment: true,
          interviewSlotId: interviewSlot.publicToken,
        },
      },
    )
    const applicationId = submitted.json().id as string
    await capture(
      'GET',
      `/api/v1/recruitment/batches/${batchId}/my-application`,
      '/api/v1/recruitment/batches/{batchId}/my-application',
      '200',
      { headers: { cookie: memberHeaders.cookie } },
    )
    await capture(
      'PATCH',
      `/api/v1/recruitment/batches/${batchId}/applications/${applicationId}`,
      '/api/v1/recruitment/batches/{batchId}/applications/{applicationId}',
      '200',
      {
        headers: memberHeaders,
        payload: {
          expectedVersion: 1,
          contact: '13900000000',
          preferences: [{ centerId: planning.id, rank: 1 }],
          acceptsAdjustment: false,
          interviewSlotId: interviewSlot.publicToken,
        },
      },
    )
    await capture(
      'POST',
      `/api/v1/recruitment/batches/${batchId}/applications/${applicationId}/withdraw`,
      '/api/v1/recruitment/batches/{batchId}/applications/{applicationId}/withdraw',
      '200',
      { headers: memberHeaders, payload: { expectedVersion: 2 } },
    )
    await capture(
      'GET',
      `/api/v1/admin/recruitment/batches/${batchId}/applications`,
      '/api/v1/admin/recruitment/batches/{batchId}/applications',
      '200',
      { headers: { cookie: ownerHeaders.cookie } },
    )
    await capture(
      'GET',
      `/api/v1/admin/recruitment/batches/${batchId}/applications/${applicationId}`,
      '/api/v1/admin/recruitment/batches/{batchId}/applications/{applicationId}',
      '200',
      { headers: { cookie: ownerHeaders.cookie } },
    )

    for (const response of live) {
      const schema = document.paths[response.path]?.[response.method]?.responses?.[response.status]
      expect(schema, `${response.method.toUpperCase()} ${response.path} ${response.status}`).toBeDefined()
      const content = 'content' in (schema as object)
        ? (schema as { content?: Record<string, { schema?: SchemaObject | { $ref: string } }> }).content
        : undefined
      expect(content?.['application/json']?.schema).toBeDefined()
      expectLiveShape(document, response.body, content!['application/json'].schema!)
    }
  })
})
