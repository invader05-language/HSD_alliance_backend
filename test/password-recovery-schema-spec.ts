import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../prisma/migrations/20260919120000_password_recovery_requests/migration.sql', import.meta.url), 'utf8')

describe('password recovery persistence contract', () => {
  it('defines a closed request state machine and named account relations', () => {
    expect(schema).toMatch(/enum PasswordRecoveryRequestStatus\s*\{\s*PENDING\s+COMPLETED\s+REJECTED\s*\}/s)
    expect(schema).toMatch(/model PasswordRecoveryRequest\s*\{/)
    expect(schema).toContain('@relation("PasswordRecoveryTarget"')
    expect(schema).toContain('@relation("PasswordRecoveryResolver"')
    expect(schema).toMatch(/model PasswordRecoveryRateLimit\s*\{/)
  })

  it('enforces one pending request per account and safe foreign key deletion behavior', () => {
    expect(migration).toContain('password_recovery_requests_one_pending_per_account')
    expect(migration).toContain('WHERE "status" = \'PENDING\'')
    expect(migration).toContain('ON DELETE RESTRICT')
    expect(migration).toContain('ON DELETE SET NULL')
    expect(schema).toContain('@@unique([ipHash, windowStartedAt])')
  })
})
