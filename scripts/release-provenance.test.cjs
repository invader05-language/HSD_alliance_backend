const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { createManifest, hashDirectory, verifySource } = require('./release-provenance.cjs')

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const createRepo = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hsd-release-provenance-'))
  git(root, 'init', '--quiet')
  git(root, 'config', 'user.email', 'release-test@example.invalid')
  git(root, 'config', 'user.name', 'Release Test')
  fs.writeFileSync(path.join(root, 'artifact.txt'), 'initial\n')
  git(root, 'add', 'artifact.txt')
  git(root, 'commit', '--quiet', '-m', 'test fixture')
  return root
}

test('verifySource accepts a clean repository and returns commit metadata', () => {
  const root = createRepo()
  const result = verifySource(root)

  assert.match(result.commit, /^[0-9a-f]{40}$/)
  assert.match(result.tree, /^[0-9a-f]{40}$/)
})

test('verifySource rejects a dirty repository before release creation', () => {
  const root = createRepo()
  fs.appendFileSync(path.join(root, 'artifact.txt'), 'uncommitted\n')

  assert.throws(() => verifySource(root), /working tree is not clean/)
})

test('createManifest records both source commits and deterministic artifact hashes', () => {
  const backendRoot = createRepo()
  const frontendRoot = createRepo()
  fs.mkdirSync(path.join(frontendRoot, '.output'))
  fs.writeFileSync(path.join(frontendRoot, '.output', 'index.mjs'), 'export default 1\n')
  git(frontendRoot, 'add', '.output/index.mjs')
  git(frontendRoot, 'commit', '--quiet', '-m', 'frontend fixture')

  const manifest = createManifest({
    releaseId: 'test-release',
    backendRoot,
    frontendRoot,
    parentProductionRelease: 'previous-release',
  })

  assert.equal(manifest.releaseId, 'test-release')
  assert.match(manifest.backendCommit, /^[0-9a-f]{40}$/)
  assert.match(manifest.backendTree, /^[0-9a-f]{40}$/)
  assert.equal(manifest.sourceDirty, false)
  assert.equal(manifest.hotfixPending, false)
  assert.match(manifest.artifactHashes.backend, /^[0-9a-f]{64}$/)
  assert.match(manifest.artifactHashes.frontend, /^[0-9a-f]{64}$/)
})

test('createManifest hashes explicit Linux build outputs while verifying clean source checkouts', () => {
  const backendRoot = createRepo()
  const frontendRoot = createRepo()
  const backendArtifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'hsd-linux-backend-artifacts-'))
  const frontendArtifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'hsd-linux-frontend-artifacts-'))
  fs.writeFileSync(path.join(backendArtifacts, 'main.js'), 'linux api build\n')
  fs.writeFileSync(path.join(frontendArtifacts, 'index.mjs'), 'linux web build\n')

  const manifest = createManifest({
    releaseId: 'linux-artifact-release',
    backendRoot,
    frontendRoot,
    artifactBackendRoot: backendArtifacts,
    artifactFrontendRoot: frontendArtifacts,
  })

  assert.equal(manifest.artifactHashes.backend, hashDirectory(backendArtifacts))
  assert.equal(manifest.artifactHashes.frontend, hashDirectory(frontendArtifacts))
})
