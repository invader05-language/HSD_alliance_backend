// Linux-only, isolated DB and object storage. The supplied ClamAV network is read-only.
const { spawn, spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const root = path.resolve(__dirname, '..')
const args = process.argv.slice(2)
const option = key => args[args.indexOf(key) + 1]
const prefix = `hsd-qr-${randomBytes(6).toString('hex')}`
const containers = []
function docker(...args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Docker ${args[0]} failed: ${result.stderr}`)
  return result.stdout.trim()
}
async function run(command, argv, env) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd: root, env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)))
  })
}
async function ready(url) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return } catch {}
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error(`Isolated service did not become ready: ${url}`)
}
const port = name => Number(docker('port', name, name.endsWith('-db') ? '5432/tcp' : name.endsWith('-minio') ? '9000/tcp' : '3010/tcp').split(':').at(-1))
async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const result = server.address().port
  await new Promise(resolve => server.close(resolve))
  return result
}
async function main() {
  const network = option('--network'), baseImage = option('--base-image')
  if (!network || !baseImage) throw new Error('Provide --network <ClamAV network> --base-image <installed bridge image> [--keep]')
  const output = path.resolve(option('--output') || `/tmp/${prefix}`)
  fs.mkdirSync(output, { recursive: true })
  const dockerfile = path.join(output, 'Dockerfile')
  if (!/^[a-zA-Z0-9./:_-]+$/.test(baseImage)) throw new Error('Invalid base image')
  fs.writeFileSync(dockerfile, `FROM ${baseImage}\nUSER root\nCOPY requirements.txt /app/requirements.txt\nRUN pip install --no-cache-dir -r /app/requirements.txt\nCOPY main.py /app/main.py\nUSER nobody\n`)
  const image = `${prefix}:tested`
  docker('build', '--quiet', '--file', dockerfile, '--tag', image, path.join(root, 'infra/storage-bridge'))
  const storagePassword = randomBytes(24).toString('hex')
  const bridgeToken = randomBytes(24).toString('hex')
  const db = `${prefix}-db`, minio = `${prefix}-minio`, bridge = `${prefix}-bridge`
  let retain = false
  try {
    docker('run', '--detach', '--rm', '--name', db, '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=hsd', '--env', 'POSTGRES_PASSWORD=hsd_isolated_qr', '--env', 'POSTGRES_DB=hsd_test', 'postgres:16-alpine')
    containers.push(db)
    docker('run', '--detach', '--rm', '--name', minio, '--network', network, '--publish', '127.0.0.1::9000', '--env', 'MINIO_ROOT_USER=hsd-qr-isolated', '--env', `MINIO_ROOT_PASSWORD=${storagePassword}`, 'minio/minio:RELEASE.2025-07-23T15-54-02Z', 'server', '/data')
    containers.push(minio)
    const storageUrl = `http://127.0.0.1:${port(minio)}`
    await ready(`${storageUrl}/minio/health/live`)
    docker('run', '--detach', '--rm', '--name', bridge, '--network', network, '--publish', '127.0.0.1::3010',
      '--env', `OBJECT_STORAGE_BRIDGE_TOKEN=${bridgeToken}`, '--env', 'OBJECT_STORAGE_BUCKET=hsd-qr-test',
      '--env', `OBJECT_STORAGE_ENDPOINT=http://${minio}:9000`, '--env', `OBJECT_STORAGE_PUBLIC_ENDPOINT=${storageUrl}`,
      '--env', 'OBJECT_STORAGE_ACCESS_KEY=hsd-qr-isolated', '--env', `OBJECT_STORAGE_SECRET_KEY=${storagePassword}`,
      '--env', 'CLAMAV_HOST=clamav', image)
    containers.push(bridge)
    const bridgeUrl = `http://127.0.0.1:${port(bridge)}`
    await ready(`${bridgeUrl}/health/live`); await ready(`${bridgeUrl}/health/scan`)
    docker('exec', bridge, 'python', '-c', 'import main,json; main.internal_s3.create_bucket(Bucket=main.BUCKET); main.internal_s3.put_bucket_policy(Bucket=main.BUCKET,Policy=json.dumps({"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":"s3:GetObject","Resource":"arn:aws:s3:::hsd-qr-test/public/*"}]}))')
    for (let attempt = 0; attempt < 50; attempt++) {
      try { docker('exec', db, 'pg_isready', '-U', 'hsd', '-d', 'hsd_test'); break } catch { await new Promise(resolve => setTimeout(resolve, 200)) }
    }
    const databaseUrl = `postgresql://hsd:hsd_isolated_qr@127.0.0.1:${port(db)}/hsd_test?schema=public`
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl,
      OBJECT_STORAGE_DRIVER: 's3', OBJECT_STORAGE_BRIDGE_URL: bridgeUrl, OBJECT_STORAGE_BRIDGE_TOKEN: bridgeToken,
      MEDIA_SCANNER_DRIVER: 'bridge', MEDIA_SCANNER_URL: `${bridgeUrl}/health/scan`, HSD_REAL_GROUP_CODE_STORAGE: 'true',
      HSD_ISOLATED_MINIO_URL: storageUrl, HSD_SCREENSHOT_FIXTURE: path.join(output, 'fixture.json') }
    await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], env)
    await run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'test/group-code-authorization.e2e-spec.ts'], env)
    if (args.includes('--keep')) {
      const apiPort = await freePort()
      const fd = fs.openSync(path.join(output, 'api.log'), 'a')
      const child = spawn(process.execPath, ['dist/main.js'], { cwd: root, env: { ...env, API_HOST: '127.0.0.1', API_PORT: String(apiPort), CORS_ORIGIN: 'http://127.0.0.1:54321' }, detached: true, stdio: ['ignore', fd, fd] })
      child.unref(); fs.closeSync(fd)
      await ready(`http://127.0.0.1:${apiPort}/api/v1/health/live`)
      fs.writeFileSync(path.join(output, 'state.json'), JSON.stringify({ containers, image, apiPid: child.pid, apiPort, bridgeUrl, storageUrl }), { mode: 0o600 })
      console.log(`Isolated screenshot stack retained: ${output}; API loopback port ${apiPort}`)
      retain = true
    }
  } catch (error) {
    if (containers.includes(bridge)) {
      const logs = spawnSync('docker', ['logs', '--tail', '60', bridge], { encoding: 'utf8' })
      console.error(logs.stdout, logs.stderr)
    }
    throw error
  } finally {
    if (!retain) for (const name of containers.reverse()) {
      if (!/^hsd-qr-[a-f0-9]{12}-(db|minio|bridge)$/.test(name)) throw new Error('Refusing non-owned cleanup')
      docker('rm', '--force', name)
    }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
