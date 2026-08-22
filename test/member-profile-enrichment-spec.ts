import { describe, expect, it } from 'vitest'
import { buildMemberProfilePlan, hashMemberProfileSnapshot, type MemberProfileManifest, type MemberProfileSnapshot } from '../src/prisma/member-profile-enrichment'

const manifest: MemberProfileManifest = {
  batchKey: 'member-enrichment-test-v1',
  members: [{
    studentId: '202402210001', name: '测试成员', centerSlug: 'baize-development',
    honors: [{ stableKey: 'award-1', title: '校级一等奖', type: '竞赛', description: '说明', awardedAt: '2026-08-01', awardedDatePrecision: 'DAY' }],
  }],
}
const snapshot: MemberProfileSnapshot[] = [{
  studentId: '202402210001', personId: 'person-1', name: '测试成员', status: 'FORMAL_MEMBER', centerSlug: 'baize-development', membershipActive: true,
  publicProfileEnabled: true, avatarAssetId: null, avatarApproved: false, importedHonorKeys: [],
}]

describe('member profile enrichment plan', () => {
  it('creates a deterministic plan for a matching formal member', () => {
    const plan = buildMemberProfilePlan(manifest, snapshot)
    expect(plan.ok).toBe(true)
    expect(plan.honorCount).toBe(1)
    expect(hashMemberProfileSnapshot(snapshot)).toHaveLength(64)
  })

  it('rejects identity, center, and active-membership conflicts before any write', () => {
    const plan = buildMemberProfilePlan(manifest, [{ ...snapshot[0]!, name: '其他人', centerSlug: 'new-media', membershipActive: false }])
    expect(plan.ok).toBe(false)
    expect(plan.errors.map((error) => error.code)).toEqual(['MEMBER_NAME_MISMATCH', 'MEMBER_CENTER_MISMATCH', 'MEMBER_NOT_FORMAL_ACTIVE'])
  })

  it('rejects duplicate honor stable keys', () => {
    const duplicate = { ...manifest, members: [{ ...manifest.members[0]!, honors: [...manifest.members[0]!.honors, manifest.members[0]!.honors[0]!] }] }
    const plan = buildMemberProfilePlan(duplicate, snapshot)
    expect(plan.ok).toBe(false)
    expect(plan.errors.some((error) => error.code === 'HONOR_STABLE_KEY_DUPLICATE')).toBe(true)
  })

  it('rejects an unsupported honor date precision before any write', () => {
    const malformed = {
      ...manifest,
      members: [{
        ...manifest.members[0]!,
        honors: [{ ...manifest.members[0]!.honors[0]!, awardedDatePrecision: 'INVALID' }],
      }],
    } as unknown as MemberProfileManifest
    const plan = buildMemberProfilePlan(malformed, snapshot)
    expect(plan.ok).toBe(false)
    expect(plan.errors).toContainEqual(expect.objectContaining({ code: 'HONOR_DATE_PRECISION_INVALID', stableKey: 'award-1' }))
  })
})
