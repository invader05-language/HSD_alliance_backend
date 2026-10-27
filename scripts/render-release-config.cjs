const validateReleaseId = (releaseId) => {
  if (typeof releaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]+$/.test(releaseId)) {
    throw new Error('invalid release id')
  }
}

const renderReleaseRuntimeEnv = (releaseId) => {
  validateReleaseId(releaseId)
  return [
    `RELEASE_ID=${releaseId}`,
    'AUTH_LOGIN_POLICY=v2',
    'LOGIN_STRATEGY_VERSION=login-v2-relaxed-20261009',
    'AUTH_VERIFY_MAX_CONCURRENT=2',
    'AUTH_VERIFY_MAX_WAITERS=8',
    'AUTH_VERIFY_MAX_WAIT_MS=2000',
    '',
  ].join('\n')
}

const renderApiWorkerDropIn = (releaseId, worker = false) => {
  validateReleaseId(releaseId)
  return [
    '[Service]',
    `WorkingDirectory=/var/www/hsd/releases/${releaseId}/backend`,
    'EnvironmentFile=',
    'EnvironmentFile=/var/lib/hsd/hsd-production.env',
    'EnvironmentFile=/var/lib/hsd/hsd-login-policy.env',
    `EnvironmentFile=/var/lib/hsd/releases/${releaseId}/release-runtime.env`,
    'ExecStart=',
    `ExecStart=/opt/hsd/node/bin/node ${worker ? 'dist/worker-main.js' : 'dist/main.js'}`,
    '',
  ].join('\n')
}

const renderWebDropIn = (releaseId) => {
  validateReleaseId(releaseId)
  return [
    '[Service]',
    `WorkingDirectory=/var/www/hsd/releases/${releaseId}/frontend`,
    'Environment=NODE_ENV=production',
    'Environment=NITRO_HOST=127.0.0.1',
    'Environment=NITRO_PORT=3000',
    'Environment=NITRO_PUBLIC_USE_MOCK_API=false',
    'Environment=NITRO_PUBLIC_API_BASE=https://114.132.236.244',
    'ExecStart=',
    'ExecStart=/opt/hsd/node/bin/node .output/server/index.mjs',
    '',
  ].join('\n')
}

module.exports = { renderReleaseRuntimeEnv, renderApiWorkerDropIn, renderWebDropIn }
