export function resolveSessionCookieSecure(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  const configured = environment.SESSION_COOKIE_SECURE?.trim().toLowerCase()
  if (!configured) return environment.NODE_ENV === 'production'
  if (configured === 'true') return true
  if (configured === 'false') return false
  throw new Error('SESSION_COOKIE_SECURE must be true or false')
}
