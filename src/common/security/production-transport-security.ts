import { resolveSessionCookieSecure } from '../../auth/session-cookie-security'

export type ProductionTransportMode = 'non-production' | 'https' | 'temporary-http'

const TEMPORARY_HTTP_ORIGIN = 'http://114.132.236.244'

export function assertProductionTransportSecurity(
  environment: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): ProductionTransportMode {
  if (environment.NODE_ENV !== 'production') return 'non-production'

  const origin = environment.CORS_ORIGIN?.trim()
  if (origin && isHttpsOrigin(origin) && resolveSessionCookieSecure(environment)) {
    return 'https'
  }

  if (environment.ALLOW_INSECURE_HTTP_PRODUCTION?.trim().toLowerCase() === 'true') {
    if (origin !== TEMPORARY_HTTP_ORIGIN) {
      throw new Error(`Temporary production HTTP is restricted to ${TEMPORARY_HTTP_ORIGIN}`)
    }
    if (resolveSessionCookieSecure(environment)) {
      throw new Error('Temporary production HTTP requires SESSION_COOKIE_SECURE=false')
    }
    const expiresAt = Date.parse(environment.INSECURE_HTTP_PRODUCTION_EXPIRES_AT?.trim() ?? '')
    if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) {
      throw new Error('Temporary production HTTP approval is missing, invalid, or expired')
    }
    return 'temporary-http'
  }

  if (!origin || !isHttpsOrigin(origin)) {
    throw new Error('CORS_ORIGIN must use HTTPS in production')
  }
  throw new Error('SESSION_COOKIE_SECURE must be true in production')
}

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
  } catch {
    return false
  }
}
