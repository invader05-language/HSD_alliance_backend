type CapabilityAccount = {
  adminLevel: string
  adminCenterId: string | null
}

export const CENTER_ADMIN_CAPABILITIES = [
  'recruitment.assessment.edit',
  'content.create',
  'content.submit_review',
] as const

export const OWNER_CAPABILITIES = [
  'recruitment.batch.manage',
  'recruitment.assessment.edit',
  'recruitment.result.publish',
  'content.create',
  'content.submit_review',
  'content.review',
  'content.publish',
  'portal.configure',
  'portal.publish',
  'member.create',
] as const

export const accountCapabilities = (account: CapabilityAccount): string[] => {
  if (account.adminLevel === 'OWNER') return [...OWNER_CAPABILITIES]
  if (account.adminLevel === 'ADMIN' && account.adminCenterId) return [...CENTER_ADMIN_CAPABILITIES]
  return []
}
