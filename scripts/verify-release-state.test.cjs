const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { hashDirectory } = require('./release-provenance.cjs')
const { verifyReleaseState } = require('./verify-release-state.cjs')

const fixture = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hsd-release-state-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const releaseRoot = path.join(root, '20261009-test-release')
  fs.mkdirSync(path.join(releaseRoot, 'backend', 'dist'), { recursive: true })
  fs.mkdirSync(path.join(releaseRoot, 'frontend', '.output'), { recursive: true })
  fs.writeFileSync(path.join(releaseRoot, 'backend', 'dist', 'main.js'), 'api\n')
  fs.writeFileSync(path.join(releaseRoot, 'frontend', '.output', 'index.mjs'), 'web\n')
  const manifest = {
    releaseId: path.basename(releaseRoot),
    backendCommit: '1'.repeat(40),
    backendTree: '2'.repeat(40),
    frontendCommit: '3'.repeat(40),
    frontendTree: '4'.repeat(40),
    sourceDirty: false,
    hotfixPending: false,
    artifactHashes: {
      backend: hashDirectory(path.join(releaseRoot, 'backend', 'dist')),
      frontend: hashDirectory(path.join(releaseRoot, 'frontend', '.output')),
    },
  }
  const write = (file, value) => fs.writeFileSync(path.join(releaseRoot, file), `${JSON.stringify(value, null, 2)}\n`)
  write('release-manifest.json', manifest)
  write('release.json', manifest)
  return { releaseRoot, manifest, write }
}

test('accepts matching release metadata and exact API/web artifact hashes', (t) => {
  const f = fixture(t)
  assert.deepEqual(verifyReleaseState(f.releaseRoot), {
    releaseId: f.manifest.releaseId,
    backendCommit: f.manifest.backendCommit,
    frontendCommit: f.manifest.frontendCommit,
    artifactHashes: f.manifest.artifactHashes,
  })
})

test('rejects mismatched compatibility metadata', (t) => {
  const f = fixture(t)
  f.write('release.json', { ...f.manifest, backendCommit: '5'.repeat(40) })
  assert.throws(() => verifyReleaseState(f.releaseRoot), /metadata mismatch: backendCommit/)
})

test('rejects release ID mismatch with the directory', (t) => {
  const f = fixture(t)
  f.write('release-manifest.json', { ...f.manifest, releaseId: 'another-release' })
  f.write('release.json', { ...f.manifest, releaseId: 'another-release' })
  assert.throws(() => verifyReleaseState(f.releaseRoot), /does not match directory/)
})

for (const artifact of ['backend', 'frontend']) {
  test(`rejects modified ${artifact} output`, (t) => {
    const f = fixture(t)
    const file = artifact === 'backend' ? 'backend/dist/main.js' : 'frontend/.output/index.mjs'
    fs.appendFileSync(path.join(f.releaseRoot, file), 'drift\n')
    assert.throws(() => verifyReleaseState(f.releaseRoot), new RegExp(`${artifact} artifact hash mismatch`))
  })
}

test('rejects missing release metadata', (t) => {
  const f = fixture(t)
  fs.unlinkSync(path.join(f.releaseRoot, 'release.json'))
  assert.throws(() => verifyReleaseState(f.releaseRoot))
})

for (const field of ['sourceDirty', 'hotfixPending']) {
  test(`rejects ${field}`, (t) => {
    const f = fixture(t)
    f.write('release-manifest.json', { ...f.manifest, [field]: true })
    f.write('release.json', { ...f.manifest, [field]: true })
    assert.throws(() => verifyReleaseState(f.releaseRoot), /not clean|pending hotfix/)
  })
}

test('rejects malformed source identifiers', (t) => {
  const f = fixture(t)
  f.write('release-manifest.json', { ...f.manifest, backendCommit: 'bad' })
  f.write('release.json', { ...f.manifest, backendCommit: 'bad' })
  assert.throws(() => verifyReleaseState(f.releaseRoot), /invalid backendCommit/)
})
