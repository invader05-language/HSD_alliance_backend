import 'reflect-metadata'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import type { OpenAPIObject } from '@nestjs/swagger'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { testOrigin } from './helpers/auth'

process.env.CORS_ORIGIN = testOrigin

describe('assessment OpenAPI contract', () => {
  let app: NestFastifyApplication

  beforeAll(async () => {
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  afterAll(async () => app?.close())

  it('documents required personal versions as compatibility fields rather than batch version gates', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json() as OpenAPIObject
    for (const name of ['RecordRoundResultDto', 'CreateAdjustmentProposalDto', 'DecideAdjustmentDto']) {
      const schema = document.components?.schemas?.[name] as { required: string[]; properties: Record<string, unknown> }
      expect(schema.required).toContain('expectedVersion')
      expect(schema.properties.expectedVersion).toMatchObject({
        type: 'number', minimum: 1,
        description: 'Compatibility field. Required positive integer; ignored for personal mutation version checks.',
      })
    }
  })

  it('documents versioned assessment and result routes with schemas, session security and CSRF', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json() as OpenAPIObject
    const routes = [
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/assessments', '200', 'AssessmentBatchResponseDto'],
      ['get', '/api/v1/admin/recruitment/batches/{batchId}/assessments/adjustment-targets', '200', 'AssessmentAdjustmentTargetCatalogResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/{applicationId}/round-results', '201', 'AssessmentRoundMutationResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/{applicationId}/adjustment-proposals', '201', 'AssessmentProposalMutationResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/{applicationId}/adjustment-decisions', '201', 'AssessmentDecisionMutationResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/{applicationId}/assessment-transfers', '201', 'AssessmentTransferMutationResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/advance', '201', 'AssessmentBatchStateResponseDto'],
      ['post', '/api/v1/admin/recruitment/batches/{batchId}/assessments/publish', '201', 'AssessmentPublicationResponseDto'],
      ['get', '/api/v1/recruitment/results/me', '200', 'MyRecruitmentResultListDto'],
      ['get', '/api/v1/recruitment/results/me/context', '200', 'MemberResultContextDto'],
    ] as const

    for (const [method, path, status, schemaName] of routes) {
      const operation = document.paths[path]?.[method]
      expect(operation, `${method.toUpperCase()} ${path}`).toBeDefined()
      expect(operation?.security).toEqual([{ sessionCookie: [] }])
      expect(operation?.responses?.[status]).toMatchObject({
        content: { 'application/json': { schema: { $ref: `#/components/schemas/${schemaName}` } } },
      })
      expect(document.components?.schemas?.[schemaName], schemaName).toBeDefined()
      expect(operation?.responses?.['400']).toEqual({ $ref: '#/components/responses/ErrorResponse' })
      if (method === 'post') {
        expect(operation?.parameters).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'X-CSRF-Token', in: 'header', required: true }),
        ]))
      }
    }

    const assessmentBatch = document.components?.schemas?.AssessmentBatchResponseDto as {
      properties?: Record<string, unknown>
      required?: string[]
    }
    expect(assessmentBatch.properties).toMatchObject({
      batch: { $ref: '#/components/schemas/AssessmentBatchDetailDto' },
      pending: { type: 'number', minimum: 0 },
      adjustmentPending: { type: 'number', minimum: 0 },
      canAdvance: { type: 'boolean' },
      advanceBlocker: { allOf: [{ $ref: '#/components/schemas/AssessmentAdvanceBlockerDto' }], nullable: true },
      nextAction: {
        type: 'string',
        enum: [
          'PUBLISH_BATCH',
          'OPEN_BATCH',
          'CLOSE_BATCH',
          'RECORD_CURRENT_ROUND_RESULTS',
          'SUBMIT_ADJUSTMENT_PROPOSALS',
          'DECIDE_ADJUSTMENTS',
          'ADVANCE_ROUND',
          'PUBLISH_RESULTS',
          'NONE',
        ],
      },
    })
    expect(assessmentBatch.required).toEqual(expect.arrayContaining([
      'batch',
      'pending',
      'adjustmentPending',
      'canAdvance',
      'advanceBlocker',
      'nextAction',
    ]))
  })

  it('documents an explicit round-one transfer capability and keeps final direction separate from application intent', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json() as OpenAPIObject
    const transfer = document.components?.schemas?.CreateAssessmentTransferDto as { required: string[]; properties: Record<string, unknown> }
    expect(transfer.required).toEqual(expect.arrayContaining(['targetCenterId', 'baizeDirection', 'expectedCurrentRound']))
    expect(transfer.properties.expectedCurrentRound).toMatchObject({ enum: [1] })
    expect(transfer.properties).not.toHaveProperty('expectedVersion')
    const result = document.components?.schemas?.MyRecruitmentResultDto as { properties: Record<string, unknown> }
    expect(result.properties).toHaveProperty('baizeDirection')
    expect(result.properties).toHaveProperty('finalBaizeDirection')
    const targets = document.paths['/api/v1/admin/recruitment/batches/{batchId}/assessments/adjustment-targets']?.get
    expect(targets?.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'includeAssessmentTransfers', in: 'query', required: false })]))
    const context = document.components?.schemas?.MemberResultContextDto as { properties: Record<string, unknown> }
    expect(context.properties).toEqual(expect.objectContaining({
      batch: expect.anything(), application: expect.anything(), stages: expect.anything(), adjustment: expect.anything(),
      assessmentTransfer: expect.anything(), currentRouting: expect.anything(), finalResult: expect.anything(),
    }))
  })
})
