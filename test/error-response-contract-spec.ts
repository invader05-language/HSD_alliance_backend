import 'reflect-metadata'
import { Controller, Get, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { ApiOkResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { describe, expect, it } from 'vitest'
import { ErrorResponse } from '../src/common/openapi/recruitment-response.dto'
import { configurePhaseOneOpenApiContract } from '../src/app.factory'

@Controller('error-contract')
class ContractController {
  @Get()
  @ApiOkResponse({ type: ErrorResponse })
  read(): ErrorResponse { throw new Error('schema only') }
}

@Module({ controllers: [ContractController] })
class ContractModule {}

describe('shared error response OpenAPI contract', () => {
  it('exposes optional integer retryAfterSeconds for clients', async () => {
    const module = await Test.createTestingModule({ imports: [ContractModule] }).compile()
    const app = module.createNestApplication(new FastifyAdapter())
    try {
      await app.init()
      const document = SwaggerModule.createDocument(app, new DocumentBuilder().build())
      configurePhaseOneOpenApiContract(document)
      const error = document.components?.schemas?.ErrorResponse as { properties?: Record<string, unknown>; required?: string[] }
      expect(error.properties?.retryAfterSeconds).toMatchObject({ type: 'integer', minimum: 0, maximum: 3600 })
      expect(error.required).not.toContain('retryAfterSeconds')
      expect(document.paths['/error-contract']?.get?.responses?.['429']).toEqual({ $ref: '#/components/responses/ErrorResponse' })
    } finally { await app.close() }
  })
})
