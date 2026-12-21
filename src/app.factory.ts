import { Logger, ValidationPipe } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify'
import { DocumentBuilder, getSchemaPath, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger'
import { AppModule } from './app.module'
import {
  DtoValidationException,
  HttpErrorFilter,
} from './common/errors/http-error.filter'
import { configureRequestContext } from './common/http/request-context'
import { CsrfGuard } from './common/security/csrf.guard'
import { SessionService } from './auth/session.service'
import { assertLoginDiagnosticsConfiguration } from './auth/login-diagnostics.service'
import { resolveSessionCookieSecure } from './auth/session-cookie-security'
import { PHASE_ONE_RESPONSE_MODELS } from './common/openapi/phase-one-response.dto'
import { PHASE_TWO_RESPONSE_MODELS } from './common/openapi/recruitment-response.dto'
import { ASSESSMENT_RESPONSE_MODELS } from './common/openapi/assessment-response.dto'
import { CONTENT_RESPONSE_MODELS } from './content/dto/content-response.dto'
import { PORTAL_RESPONSE_MODELS } from './portal/dto/portal-response.dto'
import { DASHBOARD_RESPONSE_MODELS } from './dashboard/dto/dashboard-response.dto'
import { UPLOAD_RESPONSE_MODELS } from './uploads/dto/upload.dto'
import { MEDIA_RESPONSE_MODELS } from './media/dto/media-attachment.dto'
import { PROJECT_RESPONSE_MODELS } from './projects/dto/project-response.dto'
import { ACTIVITY_RESPONSE_MODELS } from './activities/dto/activity-response.dto'
import { REGISTRATION_RESPONSE_MODELS } from './registrations/dto/registration-response.dto'
import { ActivityRegistrationFormResponseDto, RegistrationTemplateFieldResponseDto, RegistrationTemplateResponseDto, RegistrationTemplateRevisionResponseDto } from './registrations/dto/registration-template-response.dto'
import { RESOURCE_RESPONSE_MODELS } from './resources/dto/resource-response.dto'
import { HONOR_RESPONSE_MODELS } from './honors/dto/honor-response.dto'
import { GROWTH_RECORD_RESPONSE_MODELS } from './growth/dto/growth-record-response.dto'
import { HELP_RESPONSE_MODELS } from './help/dto/help-response.dto'
import { PublicHomepageStatsResponseDto } from './homepage/dto/homepage-stats-response.dto'
import { PUBLIC_TIMELINE_RESPONSE_MODELS } from './timeline/dto/public-timeline.dto'
import { assertProductionTransportSecurity } from './common/security/production-transport-security'
import { productionDeveloperHook } from './common/security/production-developer'
import { MemberNotificationDto, MemberNotificationListDto, NotificationActionResponseDto, NotificationUnreadCountDto } from './notifications/dto/notification-response.dto'
import {
  PasswordRecoveryAcceptedResponseDto,
  PasswordRecoveryPendingCountResponseDto,
  PasswordRecoveryRequestListResponseDto,
  PasswordRecoveryRequestResponseDto,
  PasswordRecoveryResetResponseDto,
  PasswordRecoveryRejectResponseDto,
} from './password-recovery/dto/password-recovery-response.dto'

export async function createApp(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    // Production is served behind the local Nginx reverse proxy. Trust only
    // loopback proxy hops so request.ip can use the forwarded client address
    // without allowing arbitrary public clients to spoof X-Forwarded-For.
    new FastifyAdapter({ trustProxy: ['127.0.0.1', '::1'] }),
    {
      logger:
        process.env.NODE_ENV === 'test'
          ? false
          : ['log', 'warn', 'error', 'fatal'],
    },
  )
  // Validate the deployment-only cookie override before the API can listen.
  // The controller calls the same resolver for every set/clear operation.
  const config = app.get(ConfigService)
  assertLoginDiagnosticsConfiguration({
    nodeEnv: config.get<string>('NODE_ENV'),
    accountHmacKey: config.get<string>('LOGIN_DIAGNOSTICS_ACCOUNT_HMAC_KEY'),
    sourceHmacKey: config.get<string>('LOGIN_DIAGNOSTICS_SOURCE_HMAC_KEY'),
  })
  const transportMode = assertProductionTransportSecurity({
    NODE_ENV: config.get<string>('NODE_ENV'),
    CORS_ORIGIN: config.get<string>('CORS_ORIGIN'),
    SESSION_COOKIE_SECURE: config.get<string>('SESSION_COOKIE_SECURE'),
    ALLOW_INSECURE_HTTP_PRODUCTION: config.get<string>('ALLOW_INSECURE_HTTP_PRODUCTION'),
    INSECURE_HTTP_PRODUCTION_EXPIRES_AT: config.get<string>('INSECURE_HTTP_PRODUCTION_EXPIRES_AT'),
  })
  if (transportMode === 'temporary-http') {
    Logger.warn(
      `Temporary insecure HTTP production transport is enabled until ${config.get<string>('INSECURE_HTTP_PRODUCTION_EXPIRES_AT')}`,
      'Bootstrap',
    )
  }
  resolveSessionCookieSecure({
    NODE_ENV: config.get<string>('NODE_ENV'),
    SESSION_COOKIE_SECURE: config.get<string>('SESSION_COOKIE_SECURE'),
  })
  const sessions = app.get(SessionService)
  const allowedOrigin = config.get<string>('CORS_ORIGIN', 'http://localhost:3000')

  app.register(cookie)
  app.register(helmet)
  app.getHttpAdapter().getInstance().addHook('onRequest', configureRequestContext)
  const fastify = app.getHttpAdapter().getInstance()
  const developerSecret = config.get<string>('HSD_PRODUCTION_DEV_SECRET')
  fastify.addHook('onRequest', productionDeveloperHook(developerSecret))
  if (developerSecret) {
    const version = config.get<string>('HSD_PRODUCTION_DEV_VERSION') ?? ''
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(version)) throw new Error('Missing HSD_PRODUCTION_DEV_VERSION')
    fastify.get('/__hsd/environment', async () => ({ environment: 'production', access: 'read-only', version }))
  }

  app.setGlobalPrefix('api/v1')
  app.enableShutdownHooks()
  app.enableCors({
    origin: allowedOrigin,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
  app.useGlobalFilters(new HttpErrorFilter())
  app.useGlobalGuards(new CsrfGuard(allowedOrigin, (sessionToken, csrfToken, scope) => sessions.validateCsrfToken(sessionToken, csrfToken, scope)))
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: (errors) => {
        const fieldErrors = Object.fromEntries(
          errors.flatMap((error) => {
            const message = Object.values(error.constraints ?? {})[0]
            return message ? [[error.property, message] as const] : []
          }),
        )
        return new DtoValidationException(Object.values(fieldErrors), fieldErrors)
      },
    }),
  )

  const openApiConfig = new DocumentBuilder()
    .setTitle('白云HSD开发者部落 API')
    .setDescription('白云HSD开发者部落 Web 服务端 API')
    .setVersion('1.0')
    .addCookieAuth('hsd_session', { type: 'apiKey', in: 'cookie', name: 'hsd_session' }, 'sessionCookie')
    .build()
  const document = SwaggerModule.createDocument(app, openApiConfig, {
    extraModels: [
      ...PHASE_ONE_RESPONSE_MODELS,
      ...PHASE_TWO_RESPONSE_MODELS,
      ...ASSESSMENT_RESPONSE_MODELS,
      ...CONTENT_RESPONSE_MODELS,
      ...PORTAL_RESPONSE_MODELS,
      ...DASHBOARD_RESPONSE_MODELS,
      ...UPLOAD_RESPONSE_MODELS,
      ...MEDIA_RESPONSE_MODELS,
      ...PROJECT_RESPONSE_MODELS,
      ...ACTIVITY_RESPONSE_MODELS,
      ...REGISTRATION_RESPONSE_MODELS,
      ActivityRegistrationFormResponseDto,
      RegistrationTemplateFieldResponseDto,
      RegistrationTemplateResponseDto,
      RegistrationTemplateRevisionResponseDto,
      ...RESOURCE_RESPONSE_MODELS,
      ...HONOR_RESPONSE_MODELS,
      ...GROWTH_RECORD_RESPONSE_MODELS,
      ...HELP_RESPONSE_MODELS,
      PublicHomepageStatsResponseDto,
      ...PUBLIC_TIMELINE_RESPONSE_MODELS,
      MemberNotificationDto,
      MemberNotificationListDto,
      NotificationUnreadCountDto,
      NotificationActionResponseDto,
      PasswordRecoveryAcceptedResponseDto,
      PasswordRecoveryPendingCountResponseDto,
      PasswordRecoveryRequestListResponseDto,
      PasswordRecoveryRequestResponseDto,
      PasswordRecoveryResetResponseDto,
      PasswordRecoveryRejectResponseDto,
    ],
  })
  configurePhaseOneOpenApiContract(document)
  closeSafeLifecycleSnapshotSchema(document)
  SwaggerModule.setup('api/docs', app, document, {
    jsonDocumentUrl: 'api/docs-json',
  })

  return app
}

function closeSafeLifecycleSnapshotSchema(document: OpenAPIObject): void {
  const snapshot = document.components?.schemas?.RecruitmentBatchLifecycleSnapshotDto
  if (!snapshot || '$ref' in snapshot) {
    throw new Error('RecruitmentBatchLifecycleSnapshotDto OpenAPI schema is required')
  }
  snapshot.additionalProperties = false
}

const mutatingPhaseOnePaths = new Set([
  'POST /api/v1/admin/password-recovery-requests/{requestId}/reset-to-initial-password',
  'POST /api/v1/admin/password-recovery-requests/{requestId}/reject',
  'POST /api/v1/auth/change-password',
  'POST /api/v1/auth/logout',
  'POST /api/v1/auth/logout-all',
  'PATCH /api/v1/members/me',
  'POST /api/v1/members/me/avatar/uploads/intents',
  'POST /api/v1/members/me/avatar/uploads/{uploadId}/complete',
  'DELETE /api/v1/members/me/avatar',
  'POST /api/v1/members/me/honors',
  'POST /api/v1/notifications/{notificationId}/read',
  'POST /api/v1/notifications/read-all',
  'PATCH /api/v1/members/me/honors/{id}/consent',
  'POST /api/v1/members/me/growth-records',
  'PATCH /api/v1/members/me/growth-records/{id}',
  'DELETE /api/v1/members/me/growth-records/{id}',
  'POST /api/v1/admin/honors/{id}/approve',
  'POST /api/v1/admin/members',
  'PATCH /api/v1/admin/members/{personId}/profile',
  'POST /api/v1/admin/members/{personId}/promote',
  'POST /api/v1/admin/accounts/{accountId}/grant',
  'POST /api/v1/admin/accounts/{accountId}/revoke',
  'POST /api/v1/admin/accounts/{accountId}/enable',
  'POST /api/v1/admin/accounts/{accountId}/disable',
  'POST /api/v1/admin/accounts/{accountId}/promote-owner',
  'POST /api/v1/admin/accounts/{accountId}/demote-owner',
  'POST /api/v1/admin/organization/memberships',
  'PATCH /api/v1/admin/organization/memberships/{personId}',
  'POST /api/v1/admin/organization/memberships/{personId}/retire',
  'POST /api/v1/admin/imports/preparatory-members/dry-run',
  'POST /api/v1/admin/imports/preparatory-members/commit',
])

const securedPhaseOnePaths = new Set([
  'GET /api/v1/admin/password-recovery-requests',
  'GET /api/v1/admin/password-recovery-requests/pending-count',
  'GET /api/v1/admin/password-recovery-requests/{requestId}',
  'GET /api/v1/auth/session',
  ...mutatingPhaseOnePaths,
  'GET /api/v1/members/me',
  'GET /api/v1/notifications',
  'GET /api/v1/notifications/unread-count',
  'GET /api/v1/members/me/honors',
  'GET /api/v1/members/me/growth-records',
  'GET /api/v1/members/me/growth-records/{id}',
  'GET /api/v1/admin/honors',
  'GET /api/v1/admin/members',
  'GET /api/v1/admin/accounts',
  'GET /api/v1/admin/organization/centers',
  'GET /api/v1/recruitment/results/me/{resultId}/responsible-contacts/{contactPersonId}',
])

const successfulPhaseOneResponses = new Map<string, { status: string; schema: string }>([
  ['POST /api/v1/auth/password-recovery-requests', { status: '202', schema: 'PasswordRecoveryAcceptedResponseDto' }],
  ['GET /api/v1/admin/password-recovery-requests', { status: '200', schema: 'PasswordRecoveryRequestListResponseDto' }],
  ['GET /api/v1/admin/password-recovery-requests/pending-count', { status: '200', schema: 'PasswordRecoveryPendingCountResponseDto' }],
  ['GET /api/v1/admin/password-recovery-requests/{requestId}', { status: '200', schema: 'PasswordRecoveryRequestResponseDto' }],
  ['POST /api/v1/admin/password-recovery-requests/{requestId}/reset-to-initial-password', { status: '200', schema: 'PasswordRecoveryResetResponseDto' }],
  ['POST /api/v1/admin/password-recovery-requests/{requestId}/reject', { status: '200', schema: 'PasswordRecoveryRejectResponseDto' }],
  ['GET /api/v1/health/live', { status: '200', schema: 'HealthLiveResponseDto' }],
  ['GET /api/v1/health/ready', { status: '200', schema: 'HealthReadyResponseDto' }],
  ['POST /api/v1/auth/login', { status: '201', schema: 'AuthSessionResponseDto' }],
  ['GET /api/v1/auth/session', { status: '200', schema: 'CurrentSessionResponseDto' }],
  ['POST /api/v1/auth/change-password', { status: '201', schema: 'AuthSessionResponseDto' }],
  ['GET /api/v1/members/me', { status: '200', schema: 'MemberProfileResponseDto' }],
  ['GET /api/v1/notifications', { status: '200', schema: 'MemberNotificationListDto' }],
  ['GET /api/v1/notifications/unread-count', { status: '200', schema: 'NotificationUnreadCountDto' }],
  ['POST /api/v1/notifications/{notificationId}/read', { status: '200', schema: 'NotificationActionResponseDto' }],
  ['POST /api/v1/notifications/read-all', { status: '200', schema: 'NotificationActionResponseDto' }],
  ['PATCH /api/v1/members/me', { status: '200', schema: 'MemberProfileResponseDto' }],
  ['POST /api/v1/members/me/avatar/uploads/intents', { status: '201', schema: 'UploadIntentResponseDto' }],
  ['POST /api/v1/members/me/avatar/uploads/{uploadId}/complete', { status: '200', schema: 'MemberAvatarUploadResponseDto' }],
  ['DELETE /api/v1/members/me/avatar', { status: '200', schema: 'MemberProfileResponseDto' }],
  ['GET /api/v1/public/members', { status: '200', schema: 'PublicMemberListResponseDto' }],
  ['GET /api/v1/public/members/{publicId}', { status: '200', schema: 'PublicMemberResponseDto' }],
  ['GET /api/v1/public/core-members', { status: '200', schema: 'PublicMemberListResponseDto' }],
  ['GET /api/v1/public/centers', { status: '200', schema: 'PublicCenterListResponseDto' }],
  ['GET /api/v1/public/centers/{publicSlug}', { status: '200', schema: 'PublicCenterDetailResponseDto' }],
  ['GET /api/v1/public/homepage/stats', { status: '200', schema: 'PublicHomepageStatsResponseDto' }],
  ['GET /api/v1/recruitment/results/me/{resultId}/responsible-contacts/{contactPersonId}', { status: '200', schema: 'RecruitmentResponsibleContactValueDto' }],
  ['GET /api/v1/admin/organization/centers', { status: '200', schema: 'AdminCenterListResponseDto' }],
  ['POST /api/v1/admin/organization/memberships', { status: '201', schema: 'OrganizationMembershipResponseDto' }],
  ['PATCH /api/v1/admin/organization/memberships/{personId}', { status: '200', schema: 'OrganizationMembershipResponseDto' }],
  ['POST /api/v1/admin/organization/memberships/{personId}/retire', { status: '200', schema: 'RetiredOrganizationMembershipResponseDto' }],
  ['POST /api/v1/admin/imports/preparatory-members/dry-run', { status: '200', schema: 'PreparatoryMemberImportReportResponseDto' }],
  ['POST /api/v1/admin/imports/preparatory-members/commit', { status: '201', schema: 'PreparatoryMemberImportReportResponseDto' }],
  ['POST /api/v1/admin/members', { status: '201', schema: 'ManagedMemberCreatedResponseDto' }],
  ['GET /api/v1/admin/members', { status: '200', schema: 'ManagedMemberListResponseDto' }],
  ['PATCH /api/v1/admin/members/{personId}/profile', { status: '200', schema: 'MemberProfileResponseDto' }],
  ['POST /api/v1/admin/members/{personId}/promote', { status: '200', schema: 'ManagedMemberResponseDto' }],
  ['GET /api/v1/admin/accounts', { status: '200', schema: 'AdminAccountListResponseDto' }],
])

export function configurePhaseOneOpenApiContract(document: OpenAPIObject): void {
  for (const schemaName of [
    'PasswordRecoveryAcceptedResponseDto',
    'PasswordRecoveryPendingCountResponseDto',
    'PasswordRecoveryTargetSummaryDto',
    'PasswordRecoveryRequestResponseDto',
    'PasswordRecoveryRequestListResponseDto',
    'PasswordRecoveryResetResponseDto',
    'PasswordRecoveryRejectResponseDto',
  ]) {
    const schema = document.components?.schemas?.[schemaName]
    if (schema && typeof schema === 'object' && !('$ref' in schema)) {
      (schema as { additionalProperties?: boolean }).additionalProperties = false
    }
  }
  document.components ??= {}
  document.components.schemas ??= {}
  document.components.responses ??= {}
  document.components.schemas.ErrorResponse = {
    type: 'object',
    required: ['code', 'message', 'requestId'],
    properties: {
      code: { type: 'string', example: 'VALIDATION_FAILED' },
      message: { type: 'string', example: 'Request could not be processed' },
      requestId: { type: 'string', example: 'req_01' },
      fieldErrors: { type: 'object', additionalProperties: { type: 'string' } },
      retryAfterSeconds: { type: 'integer', minimum: 0, maximum: 3600, description: 'Optional retry delay for HTTP 423, 429, or 503.' },
    },
  }
  document.components.responses.ErrorResponse = {
    description: 'Stable application error envelope',
    content: {
      'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } },
    },
  }

  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of ['get', 'post', 'patch', 'put', 'delete'] as const) {
      const operation = item[method]
      if (!operation) continue
      const key = `${method.toUpperCase()} ${path}`
      operation.responses ??= {}
      const success = successfulPhaseOneResponses.get(key)
      if (success) {
        operation.responses[success.status] = {
          description: 'Successful response',
          content: {
            'application/json': { schema: { $ref: getSchemaPath(success.schema) } },
          },
        }
      }
      for (const status of ['400', '401', '403', '404', '409', '422', '423', '429', '500', '503']) {
        operation.responses[status] ??= { $ref: '#/components/responses/ErrorResponse' }
      }
      if (securedPhaseOnePaths.has(key)) operation.security = [{ sessionCookie: [] }]
      if (mutatingPhaseOnePaths.has(key)) {
        operation.parameters ??= []
        if (!operation.parameters.some((parameter) => 'name' in parameter && parameter.name === 'X-CSRF-Token')) {
          operation.parameters.push({
            name: 'X-CSRF-Token',
            in: 'header',
            required: true,
            description: 'CSRF token returned by login or password-change responses',
            schema: { type: 'string' },
          })
        }
      }
    }
  }
}
