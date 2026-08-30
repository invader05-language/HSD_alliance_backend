export interface ActivityRegistrationState {
  status?: string
  registrationOpen: boolean
  registrationOverride: boolean
  publishedRevision?: { registrationEndAt: Date | null } | null
}

export function isActivityRegistrationOpen(activity: ActivityRegistrationState, now = new Date()): boolean {
  if (activity.status && activity.status !== 'PUBLISHED') return false
  if (!activity.registrationOpen) return false
  if (activity.registrationOverride) return true
  const deadline = activity.publishedRevision?.registrationEndAt
  return deadline instanceof Date && deadline > now
}
