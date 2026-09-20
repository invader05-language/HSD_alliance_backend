import { DomainError } from '../common/errors/domain-error'

export const MIN_PASSWORD_LENGTH = 6
export const MAX_PASSWORD_LENGTH = 128
export const INITIAL_PASSWORD = 'hsd1314'

const COMMON_PASSWORDS = new Set([
  'password',
  'passwordpassword',
  '123456789012345',
  'qwertyuiopasdfg',
  'letmeinletmein',
  'welcomewelcomewelcome',
  'adminadminadmin',
  'hsdhsdhsdhsdhsd',
])

export function assertPasswordPolicy(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new DomainError('PASSWORD_POLICY_VIOLATION', 'password policy violation: a password is required', 422)
  }
  if (password === INITIAL_PASSWORD) {
    throw new DomainError('INITIAL_PASSWORD_NOT_ALLOWED', 'The initial password cannot be used as a new password', 422)
  }
  const length = Array.from(password).length
  if (length < MIN_PASSWORD_LENGTH || length > MAX_PASSWORD_LENGTH) {
    throw new DomainError('PASSWORD_POLICY_VIOLATION', `password policy violation: password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`, 422)
  }
  if (COMMON_PASSWORDS.has(password.toLocaleLowerCase()) || isRepeatedCharacter(password)) {
    throw new DomainError('PASSWORD_POLICY_VIOLATION', 'password policy violation: password is too common or predictable', 422)
  }
}

const isRepeatedCharacter = (password: string): boolean => Array.from(password).length >= MIN_PASSWORD_LENGTH && /^(.)(\1)+$/u.test(password)
