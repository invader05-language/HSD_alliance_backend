const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { hashDirectory } = require('./release-provenance.cjs')

const CORE_FIELDS = [
  'releaseId',
  'backendCommit',
  'backendTree',
  'frontendCommit',
  'frontendTree',
  'sourceDirty',
  'hotfixPending',
  'artifactHashes',
]

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

const verifyReleaseState = (releaseRoot) => {
  const root = fs.realpathSync(releaseRoot)
  const releaseId = path.basename(root)
  const manifest = readJson(path.join(root, 'release-manifest.json'))
  const compatibility = readJson(path.join(root, 'release.json'))

  for (const field of CORE_FIELDS) {
    if (!isDeepStrictEqual(manifest[field], compatibility[field])) {
      throw new Error(`release metadata mismatch: ${field}`)
    }
  }
  if (manifest.releaseId !== releaseId) throw new Error('release ID does not match directory')
  if (manifest.sourceDirty !== false) throw new Error('release source is not clean')
  if (manifest.hotfixPending !== false) throw new Error('release has a pending hotfix')
  for (const field of ['backendCommit', 'backendTree', 'frontendCommit', 'frontendTree']) {
    if (!/^[0-9a-f]{40}$/.test(manifest[field] ?? '')) throw new Error(`invalid ${field}`)
  }
  if (!/^[0-9a-f]{64}$/.test(manifest.artifactHashes?.backend ?? '') ||
      !/^[0-9a-f]{64}$/.test(manifest.artifactHashes?.frontend ?? '')) {
    throw new Error('invalid artifact hashes')
  }

  const actual = {
    backend: hashDirectory(path.join(root, 'backend', 'dist')),
    frontend: hashDirectory(path.join(root, 'frontend', '.output')),
  }
  for (const artifact of ['backend', 'frontend']) {
    if (actual[artifact] !== manifest.artifactHashes[artifact]) throw new Error(`${artifact} artifact hash mismatch`)
  }
  return { releaseId, backendCommit: manifest.backendCommit, frontendCommit: manifest.frontendCommit, artifactHashes: actual }
}

if (require.main === module) {
  try {
    const releaseRoot = process.argv[2]
    if (!releaseRoot) throw new Error('usage: verify-release-state.cjs <release-directory>')
    process.stdout.write(`${JSON.stringify(verifyReleaseState(releaseRoot))}\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

module.exports = { verifyReleaseState }
