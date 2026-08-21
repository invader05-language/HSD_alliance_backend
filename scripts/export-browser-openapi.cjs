require('reflect-metadata')

const { mkdir, writeFile } = require('node:fs/promises')
const { dirname, resolve } = require('node:path')
const { createApp } = require('../dist/app.factory.js')

const destination = resolve(__dirname, '../docs/contracts/openapi.snapshot.json')

async function main() {
  const app = await createApp()
  try {
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    const response = await app.inject({ method: 'GET', url: '/api/docs-json' })
    if (response.statusCode !== 200) throw new Error(`Swagger export failed with ${response.statusCode}`)
    const document = response.json()
    const invalidPaths = Object.keys(document.paths ?? {}).filter((path) => !path.startsWith('/api/v1/'))
    if (invalidPaths.length) throw new Error(`OpenAPI contains unversioned production paths: ${invalidPaths.join(', ')}`)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
    console.info(`Exported ${Object.keys(document.paths ?? {}).length} versioned paths to ${destination}`)
  } finally {
    await app.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
