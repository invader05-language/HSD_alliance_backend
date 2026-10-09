const assert = require('node:assert/strict')
const test = require('node:test')
const { renderReleaseRuntimeEnv, renderApiWorkerDropIn, renderWebDropIn } = require('./render-release-config.cjs')

const id = '20261009-test-release'

test('orders secret inputs before versioned nonsecret overrides', () => {
  const lines = renderApiWorkerDropIn(id).split('\n')
  assert.deepEqual(lines.filter(line => line.startsWith('EnvironmentFile=')), [
    'EnvironmentFile=',
    'EnvironmentFile=/var/lib/hsd/hsd-production.env',
    'EnvironmentFile=/var/lib/hsd/hsd-login-policy.env',
    `EnvironmentFile=/var/lib/hsd/releases/${id}/release-runtime.env`,
  ])
  assert.ok(lines.includes(`WorkingDirectory=/var/www/hsd/releases/${id}/backend`))
  assert.deepEqual(lines.slice(lines.indexOf('ExecStart='), lines.indexOf('ExecStart=') + 2), [
    'ExecStart=', 'ExecStart=/opt/hsd/node/bin/node dist/main.js',
  ])
  assert.ok(renderApiWorkerDropIn(id, true).includes('ExecStart=/opt/hsd/node/bin/node dist/worker-main.js'))
  const env = Object.fromEntries(renderReleaseRuntimeEnv(id).trim().split('\n').map(line => line.split('=')))
  assert.deepEqual(env, {
    RELEASE_ID: id,
    AUTH_LOGIN_POLICY: 'v2',
    LOGIN_STRATEGY_VERSION: 'login-v2-relaxed-20261009',
    AUTH_VERIFY_MAX_CONCURRENT: '2',
    AUTH_VERIFY_MAX_WAITERS: '8',
    AUTH_VERIFY_MAX_WAIT_MS: '2000',
  })
})

test('keeps web HTTPS explicit and does not load API secret files', () => {
  const config = renderWebDropIn(id)
  assert.ok(config.includes('Environment=NITRO_PUBLIC_API_BASE=https://114.132.236.244\n'))
  assert.ok(config.includes('Environment=NITRO_PUBLIC_USE_MOCK_API=false\n'))
  assert.ok(config.includes('ExecStart=\nExecStart=/opt/hsd/node/bin/node .output/server/index.mjs\n'))
  assert.equal(config.includes('EnvironmentFile='), false)
})

test('rejects path or newline injection', () => {
  for (const bad of ['../escape', 'bad\nEnvironment=unsafe', '/absolute', '']) {
    assert.throws(() => renderReleaseRuntimeEnv(bad))
    assert.throws(() => renderApiWorkerDropIn(bad))
    assert.throws(() => renderWebDropIn(bad))
  }
})
