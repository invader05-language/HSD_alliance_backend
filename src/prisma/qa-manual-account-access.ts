import { randomUUID } from 'node:crypto'

export type QaManualAdminLevel = 'OWNER' | 'ADMIN' | 'MEMBER'
export type QaManualPersonStatus = 'FORMAL_MEMBER' | 'PREPARATORY'
export type QaManualCenterScope = 'required' | 'forbidden'

export interface QaManualAccountExpectation {
  adminLevel: QaManualAdminLevel
  adminCenterScope: QaManualCenterScope
  personStatus: QaManualPersonStatus
}

/**
 * The only account names this utility is allowed to touch. The utility is
 * intentionally narrower than the database so an operator cannot turn it
 * into a general password-reset command.
 */
export const QA_MANUAL_ACCOUNT_ALLOWLIST = {
  'qa-owner': {
    adminLevel: 'OWNER',
    adminCenterScope: 'forbidden',
    personStatus: 'FORMAL_MEMBER',
  },
  'qa-center-admin': {
    adminLevel: 'ADMIN',
    adminCenterScope: 'required',
    personStatus: 'FORMAL_MEMBER',
  },
  '202699990011': {
    adminLevel: 'ADMIN',
    adminCenterScope: 'required',
    personStatus: 'FORMAL_MEMBER',
  },
  '202699990012': {
    adminLevel: 'ADMIN',
    adminCenterScope: 'required',
    personStatus: 'FORMAL_MEMBER',
  },
  '202699990013': {
    adminLevel: 'ADMIN',
    adminCenterScope: 'required',
    personStatus: 'FORMAL_MEMBER',
  },
  '202699990010': {
    adminLevel: 'ADMIN',
    adminCenterScope: 'required',
    personStatus: 'FORMAL_MEMBER',
  },
  'qa-core-member': {
    adminLevel: 'MEMBER',
    adminCenterScope: 'forbidden',
    personStatus: 'FORMAL_MEMBER',
  },
  'qa-member': {
    adminLevel: 'MEMBER',
    adminCenterScope: 'forbidden',
    personStatus: 'FORMAL_MEMBER',
  },
  '202699990001': {
    adminLevel: 'MEMBER',
    adminCenterScope: 'forbidden',
    personStatus: 'PREPARATORY',
  },
} as const satisfies Record<string, QaManualAccountExpectation>

export type QaManualAccountUsername = keyof typeof QA_MANUAL_ACCOUNT_ALLOWLIST

export interface QaManualAccountRow {
  id: string
  username: string
  status: string
  adminLevel: string
  adminCenterId: string | null
  person: { status: string }
}

export interface QaManualAccountAccessDatabase {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>
  account: {
    findMany(args: {
      where: { username: { in: readonly string[] } }
      select: {
        id: true
        username: true
        status: true
        adminLevel: true
        adminCenterId: true
        person: { select: { status: true } }
      }
    }): Promise<readonly QaManualAccountRow[]>
  }
}

export interface QaManualAccountAccessAuth {
  changePassword(
    accountId: string,
    newPassword: string,
    context: { now: Date; requestId: string; userAgent?: string },
  ): Promise<unknown>
  logoutAll(accountId: string, context: { now: Date; requestId: string; userAgent?: string }): Promise<void>
}

export interface QaManualAccountAccessEnvironment extends Record<string, string | undefined> {
  NODE_ENV?: string
  HSD_TEST_ACCOUNT_ACCESS_CONFIRM?: string
}

export interface QaManualAccountAccessOptions {
  database: QaManualAccountAccessDatabase
  auth: QaManualAccountAccessAuth
  password: string
  environment?: QaManualAccountAccessEnvironment
  usernames?: readonly string[]
  now?: Date
}

export interface QaManualAccountAccessResult {
  database: 'hsd_test'
  usernames: QaManualAccountUsername[]
  changedCount: number
  requestId: string
}

const MIN_PASSWORD_LENGTH = 8
const CONFIRMATION_VALUE = 'hsd_test'

export async function prepareQaManualAccountAccess({
  database,
  auth,
  password,
  environment = process.env,
  usernames = Object.keys(QA_MANUAL_ACCOUNT_ALLOWLIST),
  now = new Date(),
}: QaManualAccountAccessOptions): Promise<QaManualAccountAccessResult> {
  assertEnvironment(environment)
  assertPassword(password)
  const selectedUsernames = assertUsernames(usernames)

  const databaseRows = await database.$queryRawUnsafe<Array<{ database: string }>>(
    'SELECT current_database() AS database',
  )
  if (databaseRows[0]?.database !== CONFIRMATION_VALUE) {
    throw new Error(`Manual account access is restricted to ${CONFIRMATION_VALUE}`)
  }

  const accounts = await database.account.findMany({
    where: { username: { in: selectedUsernames } },
    select: {
      id: true,
      username: true,
      status: true,
      adminLevel: true,
      adminCenterId: true,
      person: { select: { status: true } },
    },
  })
  const accountByUsername = new Map(accounts.map((account) => [account.username, account]))
  for (const username of selectedUsernames) {
    const account = accountByUsername.get(username)
    if (!account) throw new Error(`Manual test account is missing: ${username}`)
    assertAccountProjection(account, QA_MANUAL_ACCOUNT_ALLOWLIST[username])
  }

  const requestId = `qa-manual-account-access:${randomUUID()}`
  for (const username of selectedUsernames) {
    const account = accountByUsername.get(username)!
    const context = { now, requestId, userAgent: 'qa-manual-account-access' }
    await auth.changePassword(account.id, password, context)
    // AuthService creates a session as part of the normal password-change
    // flow. Revoke it immediately so this maintenance utility never leaves a
    // hidden active session on a shared test account.
    await auth.logoutAll(account.id, context)
  }

  return {
    database: 'hsd_test',
    usernames: selectedUsernames,
    changedCount: selectedUsernames.length,
    requestId,
  }
}

function assertEnvironment(environment: QaManualAccountAccessEnvironment): void {
  if (environment.NODE_ENV === 'production') {
    throw new Error('Manual account access is disabled in production')
  }
  if (environment.HSD_TEST_ACCOUNT_ACCESS_CONFIRM !== CONFIRMATION_VALUE) {
    throw new Error('HSD_TEST_ACCOUNT_ACCESS_CONFIRM=hsd_test is required')
  }
}

function assertPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error('The supplied test password does not meet the account password policy')
  }
}

function assertUsernames(usernames: readonly string[]): QaManualAccountUsername[] {
  if (usernames.length === 0) throw new Error('At least one manual test account is required')
  const seen = new Set<string>()
  const selected: QaManualAccountUsername[] = []
  for (const username of usernames) {
    if (seen.has(username)) throw new Error(`Duplicate manual test account: ${username}`)
    seen.add(username)
    if (!(username in QA_MANUAL_ACCOUNT_ALLOWLIST)) {
      throw new Error(`Account is not in the manual test account allowlist: ${username}`)
    }
    selected.push(username as QaManualAccountUsername)
  }
  return selected
}

function assertAccountProjection(
  account: QaManualAccountRow,
  expectation: QaManualAccountExpectation,
): void {
  if (account.status !== 'ENABLED') throw new Error(`Manual test account is not enabled: ${account.username}`)
  if (account.adminLevel !== expectation.adminLevel) {
    throw new Error(`Manual test account permission projection drifted: ${account.username}`)
  }
  if (account.person.status !== expectation.personStatus) {
    throw new Error(`Manual test account membership status drifted: ${account.username}`)
  }
  const hasCenterScope = Boolean(account.adminCenterId)
  if ((expectation.adminCenterScope === 'required') !== hasCenterScope) {
    throw new Error(`Manual test account center scope drifted: ${account.username}`)
  }
}
