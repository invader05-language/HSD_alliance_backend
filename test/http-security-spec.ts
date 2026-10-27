import 'reflect-metadata'
import {
  BadRequestException,
  ServiceUnavailableException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { DomainError } from '../src/common/errors/domain-error'
import {
  DtoValidationException,
  toErrorResponse,
} from '../src/common/errors/http-error.filter'
import { CsrfGuard } from '../src/common/security/csrf.guard'

const csrfTestHandler = () => undefined

function executionContextFor(request: {
  method: string
  headers: Record<string, string | undefined>
}): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => csrfTestHandler,
  } as ExecutionContext
}

describe('HTTP error contract', () => {
  it('returns the public validation envelope with its request ID', () => {
    const result = toErrorResponse(
      new DomainError(
        'VALIDATION_FAILED',
        '字段校验失败',
        422,
        { name: '姓名不能为空' },
      ),
      'req-001',
    )

    expect(result).toEqual({
      status: 422,
      body: {
        code: 'VALIDATION_FAILED',
        message: '字段校验失败',
        requestId: 'req-001',
        fieldErrors: { name: '姓名不能为空' },
      },
    })
  })

  it('hides unknown failure details from the public envelope', () => {
    const result = toErrorResponse(
      new Error('PrismaClientKnownRequestError: database password leaked'),
      'req-002',
    )

    expect(result).toEqual({
      status: 500,
      body: {
        code: 'INTERNAL_ERROR',
        message: '服务器内部错误',
        requestId: 'req-002',
      },
    })
  })

  it('does not classify an explicit non-validation bad request as field validation', () => {
    const result = toErrorResponse(
      new BadRequestException('Malformed search query'),
      'req-003',
    )

    expect(result).toEqual({
      status: 400,
      body: {
        code: 'REQUEST_FAILED',
        message: '请求处理失败',
        requestId: 'req-003',
      },
    })
  })

  it('classifies the dedicated DTO validation exception as field validation', () => {
    const result = toErrorResponse(
      new DtoValidationException(['name must not be empty']),
      'req-validation',
    )

    expect(result).toEqual({
      status: 400,
      body: {
        code: 'VALIDATION_FAILED',
        message: '字段校验失败',
        requestId: 'req-validation',
        fieldErrors: { _global: 'name must not be empty' },
      },
    })
  })

  it('preserves field names for DTO validation errors', () => {
    const result = toErrorResponse(
      new DtoValidationException(
        ['项目地址只能使用小写英文、数字和连字符'],
        { slug: '项目地址只能使用小写英文、数字和连字符' },
      ),
      'req-validation-field',
    )

    expect(result.body.fieldErrors).toEqual({
      slug: '项目地址只能使用小写英文、数字和连字符',
    })
  })

  it('keeps readiness metadata inside the stable error envelope', () => {
    const result = toErrorResponse(
      new ServiceUnavailableException({
        status: 'unavailable',
        database: 'down',
      }),
      'req-004',
    )

    expect(result).toEqual({
      status: 503,
      body: {
        code: 'SERVICE_UNAVAILABLE',
        message: '服务暂不可用',
        requestId: 'req-004',
        status: 'unavailable',
        database: 'down',
      },
    })
  })
})

describe('CSRF guard', () => {
  it('rejects an unsafe cookie-authenticated request from an untrusted origin', async () => {
    const guard: CanActivate = new CsrfGuard('http://localhost:3000')

    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(
        executionContextFor({
          method: 'POST',
          headers: {
            origin: 'https://attacker.invalid',
            cookie: 'hsd_session=x',
          },
        }),
        ),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'CSRF_ORIGIN_REJECTED' }))
  })

  it('allows safe and unauthenticated requests without a CSRF token', async () => {
    const guard: CanActivate = new CsrfGuard('http://localhost:3000')

    await expect(
      guard.canActivate(
        executionContextFor({ method: 'GET', headers: { cookie: 'hsd_session=x' } }),
      ),
    ).resolves.toBe(true)
    await expect(
      guard.canActivate(
        executionContextFor({ method: 'POST', headers: {} }),
      ),
    ).resolves.toBe(true)
  })

  it('accepts a trusted cookie-authenticated write when the injected session validator approves its CSRF token', async () => {
    const guard: CanActivate = new CsrfGuard(
      'http://localhost:3000',
      (sessionId, token) => sessionId === 'session-1' && token === 'csrf-valid',
    )

    await expect(
      guard.canActivate(
        executionContextFor({
          method: 'PATCH',
          headers: {
            origin: 'http://localhost:3000',
            cookie: 'other=x; hsd_session=session-1; hsd_csrf=csrf-valid',
            'x-csrf-token': 'csrf-valid',
          },
        }),
      ),
    ).resolves.toBe(true)
  })

  it('rejects a trusted cookie-authenticated write when the CSRF token is missing or invalid', async () => {
    const guard: CanActivate = new CsrfGuard(
      'http://localhost:3000',
      (_sessionId, token) => token === 'csrf-valid',
    )
    const invalidRequest = {
      method: 'POST',
      headers: {
        origin: 'http://localhost:3000',
        cookie: 'other=x; hsd_session=session-1; hsd_csrf=csrf-valid',
        'x-csrf-token': 'csrf-invalid',
      },
    }

    await expect(
      Promise.resolve().then(() => guard.canActivate(executionContextFor(invalidRequest))),
    ).rejects.toThrow(expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }))
    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(
          executionContextFor({
            ...invalidRequest,
            headers: {
              ...invalidRequest.headers,
              cookie: 'hsd_session=session-1',
              'x-csrf-token': 'csrf-valid',
            },
          }),
        ),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }))
    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(
        executionContextFor({
          ...invalidRequest,
          headers: { ...invalidRequest.headers, 'x-csrf-token': undefined },
        }),
        ),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }))
  })

  it('awaits an asynchronous session validator before accepting a trusted write', async () => {
    const guard: CanActivate = new CsrfGuard(
      'http://localhost:3000',
      async (sessionId, token) => sessionId === 'session-async' && token === 'csrf-async',
    )

    await expect(
      guard.canActivate(
        executionContextFor({
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            cookie: 'hsd_session=session-async; hsd_csrf=csrf-async',
            'x-csrf-token': 'csrf-async',
          },
        }),
      ),
    ).resolves.toBe(true)
  })

  it('fails closed when an asynchronous session validator rejects the token', async () => {
    const guard: CanActivate = new CsrfGuard(
      'http://localhost:3000',
      async () => false,
    )

    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(
          executionContextFor({
            method: 'POST',
            headers: {
              origin: 'http://localhost:3000',
              cookie: 'hsd_session=session-async; hsd_csrf=csrf-async',
              'x-csrf-token': 'csrf-async',
            },
          }),
        ),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' }))
  })
})

describe('HTTP request boundary', () => {
  let app: NestFastifyApplication

  beforeAll(async () => {
    process.env.CORS_ORIGIN = 'http://localhost:3000'
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  afterAll(async () => {
    await app?.close()
  })

  it('adds a cryptographic request ID and security headers to API responses', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/health/live' })

    expect(response.statusCode).toBe(200)
    expect(response.headers['x-request-id']).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
    expect(response.headers['x-content-type-options']).toBe('nosniff')
  })

  it('ignores a client request ID and emits a server-generated ID while permitting the configured credentialed origin', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: {
        origin: 'http://localhost:3000',
        'x-request-id': 'client-request-001',
      },
    })

    expect(response.headers['x-request-id']).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
    expect(response.headers['x-request-id']).not.toBe('client-request-001')
    expect(response.headers['access-control-allow-origin']).toBe(
      'http://localhost:3000',
    )
    expect(response.headers['access-control-allow-credentials']).toBe('true')
  })

  it('permits PATCH preflight requests from the configured credentialed origin', async () => {
    const response = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/recruitment/batches/example/applications/example/interview-slot',
      headers: {
        origin: 'http://localhost:3000',
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'content-type,x-csrf-token,x-request-id',
      },
    })

    expect(response.statusCode).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:3000')
    expect(response.headers['access-control-allow-methods']).toContain('PATCH')
  })
})
