import { describe, expect, it } from 'vitest'
import { INITIAL_PASSWORD, assertPasswordPolicy } from '../src/auth/password-policy'
import { DomainError } from '../src/common/errors/domain-error'

describe('password policy', () => {
  it.each([
    ['', 'empty password', 'PASSWORD_POLICY_VIOLATION'],
    [INITIAL_PASSWORD, 'initial password', 'INITIAL_PASSWORD_NOT_ALLOWED'],
    ['abcde', 'five character password', 'PASSWORD_POLICY_VIOLATION'],
    ['a'.repeat(129), 'long password', 'PASSWORD_POLICY_VIOLATION'],
    ['a'.repeat(6), 'repeated password', 'PASSWORD_POLICY_VIOLATION'],
    ['passwordpassword', 'common password', 'PASSWORD_POLICY_VIOLATION'],
  ])('rejects %s (%s)', (password, _reason, code) => {
    expect(() => assertPasswordPolicy(password)).toThrow(DomainError)
    expect(() => assertPasswordPolicy(password)).toThrowError(expect.objectContaining({ code, status: 422 }))
  })

  it('accepts a six-character password when it is not weak or repeated', () => {
    expect(() => assertPasswordPolicy('horses')).not.toThrow()
  })

  it('accepts a long passphrase without requiring character classes', () => {
    expect(() => assertPasswordPolicy('correct horse battery staple')).not.toThrow()
  })
})
