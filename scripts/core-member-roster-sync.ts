import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { PrismaClient } from '@prisma/client'
import {
  CORE_MEMBER_ROSTER_BATCH_KEY,
  CORE_MEMBER_ROSTER_TARGETS,
  CoreMemberRosterExecutionError,
  applyCoreMemberRoster,
  buildCoreMemberRosterPlan,
  currentCoreMemberRosterDatabase,
  hashCoreMemberRosterSnapshot,
  readCoreMemberRosterSnapshot,
  rollbackCoreMemberRoster,
  verifyCoreMemberRoster,
} from '../src/prisma/core-member-roster-sync'

export const CONFIRMATION = 'APPLY_CORE_MEMBER_ROSTER_20260816'

export type CliArgs = {
  command: 'plan' | 'dry-run' | 'apply' | 'verify' | 'rollback' | 'help'
  expectedDatabase?: string
  snapshotSha256?: string
  output?: string
  backupPath?: string
  backupSha256?: string
}

export const renderHelp = (): string => `Usage: pnpm core-member-roster <command> [options]

Commands:
  plan               Read a fresh redacted snapshot and build a deterministic plan.
  dry-run            Run the same preflight as plan; never writes data.
  apply              Atomically sync the fixed 18-person core member roster.
  verify             Verify all 18 core members and public projections.
  rollback           Restore only the state changed by this batch.

Write safety gates:
  --expected-database <name> must equal SELECT current_database().
  apply requires a fresh --snapshot-sha256 matching the locked transaction snapshot.
  HSD_CORE_MEMBER_ROSTER_CONFIRM=${CONFIRMATION} is required for apply/rollback.
  Production hsd writes additionally require --backup-path and --backup-sha256;
  the backup must resolve under .tmp${sep}production-backups.
  Passwords, tokens, sessions, and connection strings are never accepted or printed.

Exit codes: 0 success; 2 preflight/safety rejection; 3 snapshot/concurrency conflict; 4 transaction/invariant failure.
`

export const parseCliArgs = (argv: string[]): CliArgs => {
  const rawCommand = argv[0] ?? 'help'
  if (rawCommand === '--help' || rawCommand === '-h') return { command: 'help' }
  const command = rawCommand as CliArgs['command']
  const valid = new Set<CliArgs['command']>(['plan', 'dry-run', 'apply', 'verify', 'rollback', 'help'])
  if (!valid.has(command)) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', `Unknown command: ${rawCommand}`)
  const result: CliArgs = { command }
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', `Missing value for ${flag}`)
    if (flag === '--expected-database') result.expectedDatabase = value
    else if (flag === '--snapshot-sha256') result.snapshotSha256 = value
    else if (flag === '--output') result.output = value
    else if (flag === '--backup-path') result.backupPath = value
    else if (flag === '--backup-sha256') result.backupSha256 = value
    else throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', `Unknown option: ${flag}`)
    index += 1
  }
  return result
}

const writeReport = (report: Record<string, unknown>, output?: string): void => {
  const json = JSON.stringify(report, null, 2)
  if (output) writeFileSync(resolve(process.cwd(), output), `${json}\n`, 'utf8')
  console.log(json)
}

const assertWriteGate = (args: CliArgs, database: string, requiresSnapshot: boolean): void => {
  if (!args.expectedDatabase || args.expectedDatabase !== database) throw new CoreMemberRosterExecutionError('DATABASE_NOT_ALLOWED', 'The expected database gate is required and must match current_database()')
  if (requiresSnapshot && !args.snapshotSha256) throw new CoreMemberRosterExecutionError('SNAPSHOT_REQUIRED', 'A fresh --snapshot-sha256 is required for apply')
  if (process.env.HSD_CORE_MEMBER_ROSTER_CONFIRM !== CONFIRMATION) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'HSD_CORE_MEMBER_ROSTER_CONFIRM is missing or invalid')
}

const assertProductionBackup = (args: CliArgs, database: string): void => {
  if (database !== 'hsd') return
  if (!args.backupPath || !args.backupSha256) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'Production writes require --backup-path and --backup-sha256')
  let backupRoot: string
  let backupPath: string
  try {
    backupRoot = realpathSync(resolve(process.cwd(), '.tmp', 'production-backups'))
    backupPath = realpathSync(resolve(process.cwd(), args.backupPath))
  } catch {
    throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'Production backup path must exist and be readable')
  }
  const relativeBackupPath = relative(backupRoot, backupPath)
  if (!relativeBackupPath || relativeBackupPath === '..' || relativeBackupPath.startsWith(`..${sep}`) || isAbsolute(relativeBackupPath)) {
    throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'Production backup must resolve under .tmp/production-backups')
  }
  const actual = createHash('sha256').update(readFileSync(backupPath)).digest('hex')
  if (actual !== args.backupSha256) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'Production backup SHA-256 does not match')
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  let args: CliArgs
  try {
    args = parseCliArgs(argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 2
  }
  if (args.command === 'help') {
    console.log(renderHelp())
    return 0
  }

  const prisma = new PrismaClient()
  try {
    const database = await currentCoreMemberRosterDatabase(prisma)
    if ((args.command === 'plan' || args.command === 'dry-run') && args.expectedDatabase && args.expectedDatabase !== database) {
      throw new CoreMemberRosterExecutionError('DATABASE_NOT_ALLOWED', 'Expected database does not match current_database()')
    }

    if (args.command === 'plan' || args.command === 'dry-run') {
      const snapshot = await readCoreMemberRosterSnapshot(prisma)
      const plan = buildCoreMemberRosterPlan(snapshot)
      const studentIdByPersonId = new Map(snapshot.targets.map((target) => [target.personId, target.studentId]))
      const safeActions = plan.actions.map((action) => ({
        type: action.type,
        studentId: 'personId' in action && action.personId ? studentIdByPersonId.get(action.personId) : undefined,
      }))
      writeReport({
        database,
        batchKey: CORE_MEMBER_ROSTER_BATCH_KEY,
        snapshotSha256: hashCoreMemberRosterSnapshot(snapshot),
        targetStudentIds: CORE_MEMBER_ROSTER_TARGETS.map(({ studentId }) => studentId),
        actions: safeActions,
        errors: plan.errors,
        summary: { targetCount: CORE_MEMBER_ROSTER_TARGETS.length, actionCount: plan.actions.length },
        alreadyApplied: plan.ok ? plan.alreadyApplied : false,
        generatedAt: new Date().toISOString(),
      }, args.output)
      return plan.ok ? 0 : 2
    }

    assertWriteGate(args, database, args.command === 'apply')
    if (args.command === 'apply' || args.command === 'rollback') assertProductionBackup(args, database)
    if (args.command === 'apply') {
      const result = await applyCoreMemberRoster(prisma, { expectedDatabase: args.expectedDatabase!, expectedSnapshotSha256: args.snapshotSha256! })
      writeReport({ database, batchKey: result.batchKey, snapshotSha256: result.snapshotSha256, alreadyApplied: result.alreadyApplied, changedCount: result.changedCount, generatedAt: new Date().toISOString() }, args.output)
      return 0
    }
    if (args.command === 'verify') {
      const result = await verifyCoreMemberRoster(prisma)
      writeReport({ database, batchKey: result.batchKey, snapshotSha256: result.snapshotSha256, ok: result.ok, total: result.total, errors: result.errors, generatedAt: new Date().toISOString() }, args.output)
      return result.ok ? 0 : 2
    }
    if (args.command === 'rollback') {
      if (args.snapshotSha256) {
        const current = await readCoreMemberRosterSnapshot(prisma)
        if (hashCoreMemberRosterSnapshot(current) !== args.snapshotSha256) throw new CoreMemberRosterExecutionError('SNAPSHOT_CONFLICT', 'Rollback snapshot does not match current state')
      }
      const result = await rollbackCoreMemberRoster(prisma, { expectedDatabase: args.expectedDatabase! })
      writeReport({ database, batchKey: result.batchKey, alreadyRolledBack: result.alreadyRolledBack, generatedAt: new Date().toISOString() }, args.output)
      return 0
    }
    throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', 'Unsupported command')
  } catch (error) {
    const code = error instanceof CoreMemberRosterExecutionError ? error.code : 'INVARIANT_FAILED'
    console.error(error instanceof Error ? error.message : String(error))
    if (code === 'SNAPSHOT_CONFLICT') return 3
    if (code === 'INVARIANT_FAILED' || code === 'ROLLBACK_STATE_CHANGED' || code === 'ROLLBACK_STATE_INVALID') return 4
    return 2
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) void main().then((code) => { process.exitCode = code })
