import { runQaManualAccountAccessCli } from '../src/prisma/qa-manual-account-access-cli'

void runQaManualAccountAccessCli().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'QA manual account access failed')
  process.exitCode = 1
})
