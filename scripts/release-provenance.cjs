const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const git = (cwd, args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
}).trim()

const verifySource = (repoRoot) => {
  const status = git(repoRoot, ['status', '--porcelain=v1'])
  if (status) throw new Error(`working tree is not clean: ${repoRoot}`)

  const commit = git(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}'])
  const tree = git(repoRoot, ['rev-parse', 'HEAD^{tree}'])
  const branch = git(repoRoot, ['branch', '--show-current'])
  return { commit, tree, branch }
}

const listFiles = (root) => {
  const files = []
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) visit(absolute)
      else if (entry.isFile()) files.push(absolute)
    }
  }
  visit(root)
  return files
}

const hashDirectory = (root) => {
  if (!fs.existsSync(root)) throw new Error(`artifact directory does not exist: ${root}`)
  const entries = listFiles(root).map((absolute) => {
    const relative = path.relative(root, absolute).split(path.sep).join('/')
    const digest = crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex')
    return `${relative}\0${digest}\n`
  })
  return crypto.createHash('sha256').update(entries.join('')).digest('hex')
}

const artifactRoot = (root, directory) => {
  const candidate = path.join(root, directory)
  return fs.existsSync(candidate) ? candidate : root
}

const createManifest = ({
  releaseId,
  backendRoot,
  frontendRoot,
  parentProductionRelease,
  artifactBackendRoot,
  artifactFrontendRoot,
}) => {
  if (!releaseId || !backendRoot || !frontendRoot) throw new Error('releaseId, backendRoot, and frontendRoot are required')
  const backend = verifySource(backendRoot)
  const frontend = verifySource(frontendRoot)
  const backendArtifacts = artifactBackendRoot
    ? path.resolve(artifactBackendRoot)
    : artifactRoot(backendRoot, 'dist')
  const frontendArtifacts = artifactFrontendRoot
    ? path.resolve(artifactFrontendRoot)
    : artifactRoot(frontendRoot, '.output')
  return {
    releaseId,
    createdAt: new Date().toISOString(),
    backendCommit: backend.commit,
    backendTree: backend.tree,
    backendBranch: backend.branch,
    frontendCommit: frontend.commit,
    frontendTree: frontend.tree,
    frontendBranch: frontend.branch,
    sourceDirty: false,
    hotfixPending: false,
    parentProductionRelease: parentProductionRelease ?? null,
    artifactHashes: {
      backend: hashDirectory(backendArtifacts),
      frontend: hashDirectory(frontendArtifacts),
    },
  }
}

const parseArgs = (argv) => {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (!value.startsWith('--')) continue
    args[value.slice(2)] = argv[index + 1]
    index += 1
  }
  return args
}

const main = () => {
  const [command, ...rest] = process.argv.slice(2)
  const args = parseArgs(rest)
  if (command === 'verify-source') {
    process.stdout.write(`${JSON.stringify(verifySource(args.root ?? process.cwd()))}\n`)
    return
  }
  if (command === 'manifest') {
    const manifest = createManifest({
      releaseId: args['release-id'],
      backendRoot: args['backend-root'],
      frontendRoot: args['frontend-root'],
      artifactBackendRoot: args['artifact-backend-root'],
      artifactFrontendRoot: args['artifact-frontend-root'],
      parentProductionRelease: args.parent,
    })
    const output = args.output ? path.resolve(args.output) : undefined
    if (output) fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    else process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`)
    return
  }
  throw new Error('usage: release-provenance.cjs verify-source [--root path] | manifest --release-id id --backend-root path --frontend-root path [--artifact-backend-root path] [--artifact-frontend-root path] [--parent id] [--output path]')
}

module.exports = { createManifest, hashDirectory, verifySource }

if (require.main === module) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
