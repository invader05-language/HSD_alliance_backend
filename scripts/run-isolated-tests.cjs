const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const net = require('node:net')
const { resolve } = require('node:path')

const API_ROOT = resolve(__dirname, '..')
const CONTAINER_PREFIX = 'hsd-test-'
const POSTGRES_PASSWORD = 'hsd_local_password'
const POSTGRES_USER = 'hsd'
const POSTGRES_DATABASE = 'hsd_test'
const TEST_TIMEOUT_MILLISECONDS = 30_000

function assertSupportedNodeVersion(version = process.versions.node) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!match || Number(match[1]) !== 22 || Number(match[2]) < 19) {
    throw new Error(`Node 22.19+ is required for isolated tests; received ${version}`)
  }
}

function createContainerName(uuid = randomUUID()) {
  const normalized = uuid.replaceAll('-', '').toLowerCase()
  const name = `${CONTAINER_PREFIX}${normalized}`
  assertOwnedContainerName(name)
  return name
}

function assertOwnedContainerName(name) {
  if (!/^hsd-test-[a-f0-9]{32}$/.test(name)) {
    throw new Error(`Refusing to remove a container that is not an owned test container: ${name}`)
  }
}

function createDatabaseUrl(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid disposable PostgreSQL port: ${port}`)
  }
  return `postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${port}/${POSTGRES_DATABASE}?schema=public`
}

function parseDockerPort(output) {
  const match = /^127\.0\.0\.1:(\d+)\s*$/.exec(output)
  if (!match) throw new Error(`Docker did not return a loopback PostgreSQL port: ${output.trim()}`)
  return Number(match[1])
}

function run(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: API_ROOT,
      env: options.env ?? process.env,
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.once('error', rejectRun)
    child.once('close', (code, signal) => {
      if (code === 0) return resolveRun({ stdout, stderr })
      rejectRun(new Error(`${command} ${args.join(' ')} exited with ${signal ?? `code ${code}`}${stderr ? `: ${stderr.trim()}` : ''}`))
    })
  })
}

async function waitForPostgres(containerName) {
  const deadline = Date.now() + TEST_TIMEOUT_MILLISECONDS
  while (Date.now() < deadline) {
    try {
      await run('docker', ['exec', containerName, 'pg_isready', '-U', POSTGRES_USER, '-d', POSTGRES_DATABASE], { capture: true })
      return
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  }
  throw new Error(`Disposable PostgreSQL container ${containerName} did not become ready within ${TEST_TIMEOUT_MILLISECONDS}ms`)
}

async function waitForHostPort(port) {
  const deadline = Date.now() + TEST_TIMEOUT_MILLISECONDS
  while (Date.now() < deadline) {
    try {
      await new Promise((resolveConnection, rejectConnection) => {
        const socket = net.createConnection({ host: '127.0.0.1', port })
        socket.once('connect', () => {
          socket.destroy()
          resolveConnection()
        })
        socket.once('error', rejectConnection)
      })
      return
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  }
  throw new Error(`Disposable PostgreSQL host port ${port} did not become reachable within ${TEST_TIMEOUT_MILLISECONDS}ms`)
}

async function removeOwnedContainer(containerName) {
  assertOwnedContainerName(containerName)
  await run('docker', ['rm', '--force', containerName], { capture: true })
  console.info(`Removed owned disposable test container: ${containerName}`)
}

async function main() {
  assertSupportedNodeVersion()
  const containerName = createContainerName()
  let created = false
  try {
    await run('docker', [
      'run', '--detach', '--rm', '--name', containerName,
      '--publish', '127.0.0.1::5432',
      '--env', `POSTGRES_DB=${POSTGRES_DATABASE}`,
      '--env', `POSTGRES_USER=${POSTGRES_USER}`,
      '--env', `POSTGRES_PASSWORD=${POSTGRES_PASSWORD}`,
      'postgres:16-alpine',
    ])
    created = true
    await waitForPostgres(containerName)
    const port = parseDockerPort((await run('docker', ['port', containerName, '5432/tcp'], { capture: true })).stdout)
    await waitForHostPort(port)
    const databaseUrl = createDatabaseUrl(port)
    const testEnvironment = { ...process.env, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl }
    console.info(`Owned disposable test container: ${containerName}; database target: ${POSTGRES_DATABASE} on 127.0.0.1:${port}`)
    await run(process.execPath, [resolve(API_ROOT, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], { env: testEnvironment })
    await run(process.execPath, [resolve(API_ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', 'vitest.config.mts', ...process.argv.slice(2)], { env: testEnvironment })
  } finally {
    if (created) await removeOwnedContainer(containerName)
  }
}

module.exports = {
  assertOwnedContainerName,
  createContainerName,
  createDatabaseUrl,
  parseDockerPort,
  waitForHostPort,
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
