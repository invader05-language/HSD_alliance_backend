import type { ContentDocument, ContentRevision, PortalConfigurationSlot } from '@prisma/client'
import { toPublicContent } from '../content/content.mapper'

type ResolvedContent = ContentDocument & { publishedRevision: ContentRevision | null }

export const toPortalContent = (content: ResolvedContent | null) => content ? toPublicContent(content) : null

export const toPortalEntry = (entry: {
  slot: PortalConfigurationSlot
  position: number
}, content: unknown | null, options?: {
  reference?: { entityType: string; sourceId: string }
  invalidReason?: string
}) => ({
  slot: entry.slot.toLowerCase(),
  position: entry.position,
  ...(options?.reference ? { reference: options.reference } : {}),
  ...(options?.invalidReason ? { invalidReason: options.invalidReason } : {}),
  content,
})
