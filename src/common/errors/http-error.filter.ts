import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  HttpException,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { DomainError } from './domain-error'

export interface ErrorResponse {
  status: number
  body: {
    code: string
    message: string
    requestId: string
    fieldErrors?: Record<string, string>
    [key: string]: unknown
  }
}

export class DtoValidationException extends BadRequestException {
  constructor(messages: string[], fieldErrors?: Record<string, string>) {
    super({ message: messages, ...(fieldErrors ? { fieldErrors } : {}) })
  }
}

function validationFieldErrors(exception: DtoValidationException): Record<string, string> | undefined {
  const response = exception.getResponse() as { message?: unknown; fieldErrors?: unknown }
  if (response.fieldErrors && typeof response.fieldErrors === 'object' && !Array.isArray(response.fieldErrors)) {
    return Object.fromEntries(
      Object.entries(response.fieldErrors).filter(([, value]) => typeof value === 'string'),
    )
  }
  const message = response.message
  return Array.isArray(message) && message.length > 0
    ? { _global: message.join(', ') }
    : undefined
}

export function toErrorResponse(exception: unknown, requestId: string): ErrorResponse {
  if (exception instanceof DomainError) {
    return {
      status: exception.status,
      body: {
        code: exception.code,
        message: exception.message,
        requestId,
        ...(exception.fieldErrors ? { fieldErrors: exception.fieldErrors } : {}),
      },
    }
  }

  if (exception instanceof DtoValidationException) {
    return {
      status: exception.getStatus(),
      body: {
        code: 'VALIDATION_FAILED',
        message: '字段校验失败',
        requestId,
        ...(validationFieldErrors(exception)
          ? { fieldErrors: validationFieldErrors(exception) }
          : {}),
      },
    }
  }

  if (exception instanceof HttpException) {
    const exceptionBody = exception.getResponse()
    if (
      typeof exceptionBody === 'object' &&
      exceptionBody !== null &&
      (exceptionBody as Record<string, unknown>).status === 'unavailable' &&
      (exceptionBody as Record<string, unknown>).database === 'down'
    ) {
      return {
        status: exception.getStatus(),
        body: {
          code: 'SERVICE_UNAVAILABLE',
          message: '服务暂不可用',
          requestId,
          status: 'unavailable',
          database: 'down',
        },
      }
    }

    return {
      status: exception.getStatus(),
      body: {
        code: 'REQUEST_FAILED',
        message: '请求处理失败',
        requestId,
      },
    }
  }

  return {
    status: 500,
    body: {
      code: 'INTERNAL_ERROR',
      message: '服务器内部错误',
      requestId,
    },
  }
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name)

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp()
    const request = context.getRequest<FastifyRequest>()
    const reply = context.getResponse<FastifyReply>()
    const requestId = request.requestId ?? 'unknown'
    if (exception instanceof DomainError && exception.cause instanceof Error) {
      // Keep the original frames for operators without printing its message,
      // which may contain a username, address, or supplied credential.
      const frames = exception.cause.stack?.split(/\r?\n/).filter((line) => /^\s+at /.test(line)).join('\n')
      this.logger.error(`Authentication failure for requestId=${requestId}`, frames)
    }
    if (!(exception instanceof DomainError) && !(exception instanceof HttpException)) {
      this.logger.error(
        `Unhandled exception for requestId=${requestId}`,
        exception instanceof Error ? exception.stack : String(exception),
      )
    }
    const response = toErrorResponse(exception, requestId)
    reply.status(response.status).send(response.body)
  }
}
