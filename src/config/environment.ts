const DEFAULT_API_HOST = '127.0.0.1'
const DEFAULT_API_PORT = 3001
const DEFAULT_CORS_ORIGIN = 'http://localhost:3000'

const NODE_ENV_VALUES = new Set(['development', 'test', 'production'])

function readString(
  config: Record<string, unknown>,
  key: string,
  fallback?: string,
): string {
  const value = config[key] ?? fallback

  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${key} is required`)
  }

  return value.trim()
}

function readPort(config: Record<string, unknown>): number {
  const rawPort = config.API_PORT ?? DEFAULT_API_PORT
  const port = typeof rawPort === 'number' ? rawPort : Number(rawPort)

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('API_PORT must be an integer between 1 and 65535')
  }

  return port
}

export function validateEnvironment(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const nodeEnv = readString(config, 'NODE_ENV', 'development')

  if (!NODE_ENV_VALUES.has(nodeEnv)) {
    throw new Error('NODE_ENV must be development, test, or production')
  }

  return {
    ...config,
    NODE_ENV: nodeEnv,
    API_HOST: readString(config, 'API_HOST', DEFAULT_API_HOST),
    API_PORT: readPort(config),
    CORS_ORIGIN: readString(config, 'CORS_ORIGIN', DEFAULT_CORS_ORIGIN),
    DATABASE_URL: readString(config, 'DATABASE_URL'),
  }
}
