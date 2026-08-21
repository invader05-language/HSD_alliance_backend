import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { PrismaClient } from '@prisma/client'
import {
  ACTIVATION_BATCH_KEY,
  ACTIVATION_TARGETS,
  ActivationExecutionError,
  applyActivation,
  buildAllianceOwnerActivationPlan,
  hashActivationSnapshot,
  readActivationSnapshot,
  retireTestOwner,
  rollbackActivation,
  verifyActivation,
} from '../src/prisma/alliance-owner-activation'

const CONFIRMATION = 'ACTIVATE_XU_YIMING_AND_GUO_ZHANLIANG'

export interface CliArgs {
  command: 'plan' | 'dry-run' | 'apply' | 'verify' | 'rollback' | 'retire-test-owner' | 'help'
  expectedDatabase?: string
  snapshotSha256?: string
  output?: string
  backupPath?: string
  backupSha256?: string
}

export const renderHelp = (): string => `Usage: pnpm owner-activation <command> [options]

Commands:
  plan               Read a fresh redacted snapshot and build a deterministic plan.
  dry-run            Run the same preflight as plan; never writes data.
  apply              Atomically activate two alliance owners and seven ministers.
  verify             Verify the activated ownership, positions, projections and identities.
  rollback           Restore the pre-activation state while the bootstrap account exists.
  retire-test-owner  Transfer bootstrap references and physically remove test-owner (gated).

Write safety gates:
  --expected-database <name> must equal SELECT current_database().
  --snapshot-sha256 <hex> must match a fresh snapshot inside the transaction.
  HSD_OWNER_ACTIVATION_CONFIRM=${CONFIRMATION} is required for write commands.
  Production hsd writes additionally require --backup-path and --backup-sha256;
  the backup must be under .tmp${sep}production-backups and match its SHA-256.
  Passwords are never accepted as CLI arguments or written to reports.

Exit codes: 0 success; 2 preflight/safety rejection with zero writes; 3 snapshot/concurrency conflict;
4 transaction failure/rollback; 5 manual backup recovery assessment required.
`

export const parseCliArgs = (argv: string[]): CliArgs => {
  const rawCommand = argv[0] ?? 'help'
  if (rawCommand === '--help' || rawCommand === '-h') return { command: 'help' }
  const command = rawCommand as CliArgs['command']
  const validCommands = new Set<CliArgs['command']>(['plan', 'dry-run', 'apply', 'verify', 'rollback', 'retire-test-owner', 'help'])
  if (!validCommands.has(command)) throw new ActivationExecutionError('INVALID_ARGUMENT', `Unknown command: ${command}`)
  const result: CliArgs = { command }
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === '--help' || flag === '-h') return { command: 'help' }
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new ActivationExecutionError('INVALID_ARGUMENT', `Missing value for ${flag}`)
    if (flag === '--expected-database') result.expectedDatabase = value
    else if (flag === '--snapshot-sha256') result.snapshotSha256 = value
    else if (flag === '--output') result.output = value
    else if (flag === '--backup-path') result.backupPath = value
    else if (flag === '--backup-sha256') result.backupSha256 = value
    else throw new ActivationExecutionError('INVALID_ARGUMENT', `Unknown option: ${flag}`)
    index += 1
  }
  return result
}

const writeReport = (report: Record<string, unknown>, output?: string): void => {
  const json = JSON.stringify(report, null, 2)
  if (output) writeFileSync(resolve(process.cwd(), output), `${json}\n`, 'utf8')
  console.log(json)
}

const planReport = (plan: ReturnType<typeof buildAllianceOwnerActivationPlan>, database: string) => ({
  database,
  batchKey: ACTIVATION_BATCH_KEY,
  snapshotSha256: plan.snapshotSha256,
  targetStudentIds: ACTIVATION_TARGETS.map(({ studentId }) => studentId),
  actions: plan.actions,
  errors: plan.errors,
  warnings: plan.warnings,
  summary: plan.summary,
  alreadyApplied: plan.ok ? plan.alreadyApplied : false,
  generatedAt: new Date().toISOString(),
})

const assertWriteGate = (args: CliArgs, database: string): void => {
  if (!args.expectedDatabase || args.expectedDatabase !== database) throw new ActivationExecutionError('DATABASE_NOT_ALLOWED', 'The expected database gate is required and must match current_database()')
  if (!args.snapshotSha256) throw new ActivationExecutionError('SNAPSHOT_REQUIRED', 'A fresh --snapshot-sha256 is required for write commands')
  if (process.env.HSD_OWNER_ACTIVATION_CONFIRM !== CONFIRMATION) throw new ActivationExecutionError('CONFIRMATION_REQUIRED', 'HSD_OWNER_ACTIVATION_CONFIRM is missing or invalid')
}

const assertProductionBackup = (args: CliArgs, database: string): void => {
  if (database !== 'hsd') return
  if (!args.backupPath || !args.backupSha256) throw new ActivationExecutionError('BACKUP_REQUIRED', 'Production writes require --backup-path and --backup-sha256')
  let backupRoot: string
  let backupPath: string
  try {
    backupRoot = realpathSync(resolve(process.cwd(), '.tmp', 'production-backups'))
    backupPath = realpathSync(resolve(process.cwd(), args.backupPath))
  } catch {
    throw new ActivationExecutionError('BACKUP_REQUIRED', 'Production backup path must exist and be readable')
  }
  const relativeBackupPath = relative(backupRoot, backupPath)
  if (!relativeBackupPath || relativeBackupPath === '..' || relativeBackupPath.startsWith(`..${sep}`) || isAbsolute(relativeBackupPath)) {
    throw new ActivationExecutionError('BACKUP_PATH_INVALID', 'Production backup must resolve under .tmp/production-backups')
  }
  const actual = createHash('sha256').update(readFileSync(backupPath)).digest('hex')
  if (actual !== args.backupSha256) throw new ActivationExecutionError('BACKUP_HASH_MISMATCH', 'Production backup SHA-256 does not match')
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: CliArgs
  try {
    args = parseCliArgs(argv)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    return 2
  }
  if (args.command === 'help') {
    console.log(renderHelp())
    return 0
  }

  const prisma = new PrismaClient()
  try {
    const database = (await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`).at(0)?.current_database
    if (!database) throw new ActivationExecutionError('DATABASE_UNAVAILABLE', 'Unable to determine current database')
    if ((args.command === 'plan' || args.command === 'dry-run') && args.expectedDatabase && args.expectedDatabase !== database) throw new ActivationExecutionError('DATABASE_NOT_ALLOWED', 'Expected database does not match current_database()')

    if (args.command === 'plan' || args.command === 'dry-run') {
      const snapshot = await readActivationSnapshot(prisma)
      const plan = buildAllianceOwnerActivationPlan(snapshot)
      writeReport(planReport(plan, database), args.output)
      return plan.ok ? 0 : 2
    }
    assertWriteGate(args, database)
    assertProductionBackup(args, database)

    if (args.command === 'apply') {
      const result = await applyActivation(prisma, { expectedDatabase: args.expectedDatabase!, expectedSnapshotSha256: args.snapshotSha256! })
      writeReport({ database, batchKey: result.batchKey, snapshotSha256: result.snapshotSha256, alreadyApplied: result.alreadyApplied, createdPositionIds: result.createdPositionIds, generatedAt: new Date().toISOString() }, args.output)
      return 0
    }
    if (args.command === 'verify') {
      const result = await verifyActivation(prisma)
      writeReport({ database, batchKey: ACTIVATION_BATCH_KEY, snapshotSha256: result.snapshotSha256, ok: result.ok, errors: result.errors, warnings: result.warnings, generatedAt: new Date().toISOString() }, args.output)
      return result.ok ? 0 : 2
    }
    if (args.command === 'rollback') {
      const snapshot = await readActivationSnapshot(prisma)
      if (hashActivationSnapshot(snapshot) !== args.snapshotSha256) throw new ActivationExecutionError('SNAPSHOT_CONFLICT', 'Rollback snapshot does not match current state')
      const result = await rollbackActivation(prisma)
      writeReport({ database, batchKey: result.batchKey, alreadyRolledBack: result.alreadyRolledBack, generatedAt: new Date().toISOString() }, args.output)
      return 0
    }
    if (args.command === 'retire-test-owner') {
      const result = await retireTestOwner(prisma, { expectedDatabase: args.expectedDatabase!, expectedSnapshotSha256: args.snapshotSha256 })
      writeReport({ database, batchKey: result.batchKey, alreadyRetired: result.alreadyRetired, transferredUploadCount: result.transferredUploadCount, transferredProjectCount: result.transferredProjectCount, transferredPositionCount: result.transferredPositionCount, generatedAt: new Date().toISOString() }, args.output)
      return 0
    }
    throw new ActivationExecutionError('INVALID_ARGUMENT', 'Unsupported owner activation command')
  } catch (error) {
    const code = error instanceof ActivationExecutionError ? error.code : 'TRANSACTION_FAILED'
    console.error(error instanceof Error ? error.message : String(error))
    if (code === 'SNAPSHOT_CONFLICT') return 3
    if (code === 'INVARIANT_FAILED' || code === 'TRANSACTION_FAILED') return 4
    return 2
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  void main().then((code) => { process.exitCode = code })
}
