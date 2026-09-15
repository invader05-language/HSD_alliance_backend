import { describe, expect, it } from 'vitest'
import { assertPasswordPolicy } from '../src/auth/password-policy'
import { DomainError } from '../src/common/errors/domain-error'

describe('password policy', () => {
  it.each([
    ['', 'empty password', 'PASSWORD_POLICY_VIOLATION'],
    ['hsd1314', 'initial password', 'INITIAL_PASSWORD_NOT_ALLOWED'],
    ['correct-horse', 'short password', 'PASSWORD_POLICY_VIOLATION'],
    ['a'.repeat(129), 'long password', 'PASSWORD_POLICY_VIOLATION'],
    ['passwordpassword', 'common password', 'PASSWORD_POLICY_VIOLATION'],
  ])('rejects %s (%s)', (password, _reason, code) => {
    expect(() => assertPasswordPolicy(password)).toThrow(DomainError)
    expect(() => assertPasswordPolicy(password)).toThrowError(expect.objectContaining({ code, status: 422 }))
  })

  it('accepts a long passphrase without requiring character classes', () => {
    expect(() => assertPasswordPolicy('correct horse battery staple')).not.toThrow()
  })
})
