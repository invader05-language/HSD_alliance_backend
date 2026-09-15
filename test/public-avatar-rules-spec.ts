import { describe, expect, it } from 'vitest'
import { safeAvatar } from '../src/members/public-member.mapper'

describe('public avatar runtime projection', () => {
  it('publishes a bound ready asset without a separate approval gate', () => {
    expect(safeAvatar({ publicToken: 'opaque-avatar-token' }, false)).toEqual({
      kind: 'asset',
      publicToken: 'opaque-avatar-token',
    })
  })

  it('uses the default avatar when there is no bound asset', () => {
    expect(safeAvatar(null, false)).toEqual({ kind: 'default', variant: 'white-hsd' })
  })
})
