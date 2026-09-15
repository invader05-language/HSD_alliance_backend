import { resolveSessionCookieSecure } from '../../auth/session-cookie-security'

export function assertProductionTransportSecurity(environment: NodeJS.ProcessEnv = process.env): void {
  if (environment.NODE_ENV !== 'production') return

  const origin = environment.CORS_ORIGIN?.trim()
  if (!origin || !isHttpsOrigin(origin)) {
    throw new Error('CORS_ORIGIN must use HTTPS in production')
  }
  if (!resolveSessionCookieSecure(environment)) {
    throw new Error('SESSION_COOKIE_SECURE must be true in production')
  }
}

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password
  } catch {
    return false
  }
}
