import { describe, expect, it, vi } from 'vitest'
import { runQaManualAccountAccessCli } from '../src/prisma/qa-manual-account-access-cli'
import {
  QA_MANUAL_ACCOUNT_ALLOWLIST,
  prepareQaManualAccountAccess,
  type QaManualAccountAccessAuth,
  type QaManualAccountAccessDatabase,
} from '../src/prisma/qa-manual-account-access'

const TEST_PASSWORD = 'test-password-not-for-output'

const accountRows = (overrides: Partial<Record<keyof typeof QA_MANUAL_ACCOUNT_ALLOWLIST, Partial<{
  id: string
  status: string
  adminLevel: string
  adminCenterId: string | null
  personStatus: string
}>>> = {}) => Object.entries(QA_MANUAL_ACCOUNT_ALLOWLIST).map(([username, expectation], index) => {
  const override = overrides[username as keyof typeof QA_MANUAL_ACCOUNT_ALLOWLIST] ?? {}
  return {
    id: override.id ?? `account-${index + 1}`,
    username,
    status: override.status ?? 'ENABLED',
    adminLevel: override.adminLevel ?? expectation.adminLevel,
    adminCenterId: override.adminCenterId ?? (expectation.adminCenterScope === 'required' ? `center-${index + 1}` : null),
    person: { status: override.personStatus ?? expectation.personStatus },
  }
})

const createDatabase = (rows = accountRows()): QaManualAccountAccessDatabase => ({
  $queryRawUnsafe: vi.fn(async () => [{ database: 'hsd_test' }]),
  account: {
    findMany: vi.fn(async () => rows),
  },
})

const createAuth = (): QaManualAccountAccessAuth => ({
  changePassword: vi.fn(async () => undefined),
  logoutAll: vi.fn(async () => undefined),
})

const environment = {
  NODE_ENV: 'test',
  HSD_TEST_ACCOUNT_ACCESS_CONFIRM: 'hsd_test',
}

describe('qa manual account access preparation', () => {
  it('keeps the white-ze minister account constrained to an enabled ADMIN with center scope', () => {
    expect(QA_MANUAL_ACCOUNT_ALLOWLIST['202699990010']).toEqual({
      adminLevel: 'ADMIN',
      adminCenterScope: 'required',
      personStatus: 'FORMAL_MEMBER',
    })
  })

  it('requires the runtime password before starting the Nest application context', async () => {
    const previousPassword = process.env.QA_MANUAL_ACCOUNT_PASSWORD
    delete process.env.QA_MANUAL_ACCOUNT_PASSWORD

    await expect(runQaManualAccountAccessCli()).rejects.toThrow('QA_MANUAL_ACCOUNT_PASSWORD')

    if (previousPassword === undefined) delete process.env.QA_MANUAL_ACCOUNT_PASSWORD
    else process.env.QA_MANUAL_ACCOUNT_PASSWORD = previousPassword
  })

  it('rejects production mode before reading or changing any account', async () => {
    const database = createDatabase()
    const auth = createAuth()

    await expect(prepareQaManualAccountAccess({
      database,
      auth,
      password: TEST_PASSWORD,
      environment: { ...environment, NODE_ENV: 'production' },
    })).rejects.toThrow('production')

    expect(database.$queryRawUnsafe).not.toHaveBeenCalled()
    expect(auth.changePassword).not.toHaveBeenCalled()
  })

  it('requires an explicit hsd_test confirmation', async () => {
    await expect(prepareQaManualAccountAccess({
      database: createDatabase(),
      auth: createAuth(),
      password: TEST_PASSWORD,
      environment: { NODE_ENV: 'test' },
    })).rejects.toThrow('HSD_TEST_ACCOUNT_ACCESS_CONFIRM')
  })

  it('refuses to operate when the connected database is not hsd_test', async () => {
    const database = createDatabase()
    vi.mocked(database.$queryRawUnsafe).mockResolvedValue([{ database: 'hsd' }])

    await expect(prepareQaManualAccountAccess({
      database,
      auth: createAuth(),
      password: TEST_PASSWORD,
      environment,
    })).rejects.toThrow('hsd_test')
  })

  it('rejects account names outside the fixed manual-test allowlist', async () => {
    await expect(prepareQaManualAccountAccess({
      database: createDatabase(),
      auth: createAuth(),
      password: TEST_PASSWORD,
      environment,
      usernames: ['unexpected-account'],
    })).rejects.toThrow('allowlist')
  })

  it('rejects a password that is shorter than the application policy', async () => {
    const database = createDatabase()
    const auth = createAuth()

    await expect(prepareQaManualAccountAccess({
      database,
      auth,
      password: 'short',
      environment,
    })).rejects.toThrow('password policy')

    expect(database.$queryRawUnsafe).not.toHaveBeenCalled()
    expect(auth.changePassword).not.toHaveBeenCalled()
  })

  it('changes only enabled accounts with the expected permission projection and returns no password', async () => {
    const database = createDatabase()
    const auth = createAuth()

    const result = await prepareQaManualAccountAccess({
      database,
      auth,
      password: TEST_PASSWORD,
      environment,
    })

    expect(auth.changePassword).toHaveBeenCalledTimes(Object.keys(QA_MANUAL_ACCOUNT_ALLOWLIST).length)
    expect(auth.logoutAll).toHaveBeenCalledTimes(Object.keys(QA_MANUAL_ACCOUNT_ALLOWLIST).length)
    expect(result.usernames).toEqual(Object.keys(QA_MANUAL_ACCOUNT_ALLOWLIST))
    expect(JSON.stringify(result)).not.toContain(TEST_PASSWORD)
    expect(JSON.stringify(result)).not.toContain('passwordHash')
  })

  it('refuses a role or membership drift before changing any password', async () => {
    const database = createDatabase()
    const auth = createAuth()
    const rows = accountRows({ 'qa-member': { adminLevel: 'ADMIN' } })
    vi.mocked(database.account.findMany).mockResolvedValue(rows)

    await expect(prepareQaManualAccountAccess({
      database,
      auth,
      password: TEST_PASSWORD,
      environment,
    })).rejects.toThrow('qa-member')

    expect(auth.changePassword).not.toHaveBeenCalled()
  })
})
