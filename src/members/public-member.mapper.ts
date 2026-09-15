import { formatHonorDateLabel } from '../honors/honor-date'

export interface MemberProjectionRecord {
  id: string
  name: string
  grade: string
  className: string
  bio: string | null
  avatarAssetId: string | null
  avatarApproved: boolean
  avatarAsset: { publicToken: string } | null
  baizeDirection: BaizeDirection | null
  publicMemberProjection: {
    publicId: string
    publicToken: string
    membership: {
      duty: 'REGULAR' | 'CORE'
      center: { id: string; slug: string; name: string }
    }
  } | null
  organizationPositions?: Array<{
    type: 'ALLIANCE_OWNER' | 'CENTER_MINISTER' | 'PROJECT_LEAD'
    centerId: string | null
  }>
  honors: Array<{
    publicId: string
    title: string
    type: string
    description: string
    awardedAt: Date
    awardedDatePrecision: 'DAY' | 'MONTH' | 'YEAR' | 'UNKNOWN'
  }>
}

/** Runtime public visibility is determined by the current formal-member projection.
 * `avatarApproved` is retained in storage for write-path compatibility, but it is
 * no longer a second publication gate for an asset that is already bound to a
 * public member. */
export const safeAvatar = (avatarAsset: { publicToken: string } | null, _avatarApproved?: boolean) =>
  avatarAsset
    ? { kind: 'asset' as const, publicToken: avatarAsset.publicToken }
    : { kind: 'default' as const, variant: 'white-hsd' as const }

export const publicMember = (person: MemberProjectionRecord) => {
  const membership = person.publicMemberProjection?.membership
  const publicProjection = person.publicMemberProjection
  if (!membership || !publicProjection) throw new Error('Public member projection requires current membership')
  const result = {
    publicId: publicProjection.publicToken,
    name: person.name,
    grade: person.grade,
    className: person.className,
    avatar: safeAvatar(person.avatarAsset),
    center: { publicSlug: membership.center.slug, name: membership.center.name },
    duty: membership.duty,
    honors: person.honors.map((honor) => ({
      id: honor.publicId,
      title: honor.title,
      type: honor.type,
      description: honor.description,
      awardedAt: honor.awardedAt.toISOString().slice(0, 10),
      awardedDatePrecision: honor.awardedDatePrecision.toLowerCase(),
      awardedDateLabel: formatHonorDateLabel(honor.awardedAt, honor.awardedDatePrecision),
      featured: false,
    })),
    positions: (person.organizationPositions ?? []).map((position) => ({
      type: position.type,
      ...(position.centerId ? { centerPublicSlug: membership.center.slug } : {}),
    })),
    ...(person.bio ? { bio: person.bio, biography: person.bio } : {}),
  }
  return membership.center.slug === 'baize-development' && person.baizeDirection
    ? { ...result, baizeDirection: person.baizeDirection }
    : result
}

import type { BaizeDirection } from '@prisma/client'
