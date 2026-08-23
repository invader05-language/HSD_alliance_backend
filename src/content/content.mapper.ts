import type { ContentDocument, ContentRevision } from '@prisma/client'
import { posix } from 'node:path'
import { RECRUITMENT_AUTOMATION_ACTOR_ID } from './content.constants'

export type ContentWithWorkingRevision = ContentDocument & { workingRevision: ContentRevision | null }
export type ContentWithPublishedRevision = ContentDocument & { publishedRevision: ContentRevision | null }
export interface AdminContentProjection extends Pick<
  ContentDocument,
  | 'id' | 'publicId' | 'centerId' | 'slug' | 'kind' | 'status' | 'version' | 'createdByAccountId'
  | 'rejectionReason' | 'publishedAt' | 'offlineAt' | 'offlineReason' | 'createdAt' | 'updatedAt'
> {
  workingRevision: Pick<
    ContentRevision,
    'revisionNumber' | 'title' | 'summary' | 'tag' | 'internalTarget' | 'expiresAt' | 'blocks' | 'internalNote'
  > | null
  publishedRevision?: Pick<ContentRevision, 'revisionNumber'> | null
}
export interface AdminContentSummaryProjection extends Pick<
  ContentDocument,
  | 'id' | 'publicId' | 'centerId' | 'slug' | 'kind' | 'status' | 'version' | 'createdByAccountId'
  | 'createdAt' | 'updatedAt' | 'publishedAt' | 'offlineAt'
> {
  workingRevision: Pick<ContentRevision, 'revisionNumber' | 'title' | 'summary'>
}
export interface ContentActorRecord { id: string; username: string; person: { name: string } }
export interface AdminContentActor {
  type: 'account' | 'system'
  accountId: string | null
  username: string | null
  displayName: string
}

const safeOwnedMediaUrl = (value: string) => /^\/api\/v1\/public\/media\/[A-Za-z0-9_-]+(?:\/thumbnail)?$/.test(value)

const decodePath = (value: string) => {
  let decoded = value
  for (let pass = 0; pass < 5; pass += 1) {
    const next = decodeURIComponent(decoded)
    if (next === decoded) return decoded
    decoded = next
  }
  return /%[0-9a-f]{2}/i.test(decoded) ? null : decoded
}

const safeLegacyImageUrl = (value: unknown) => {
  if (typeof value !== 'string' || value.includes('\\')) return false
  let decoded: string | null
  try {
    decoded = decodePath(value)
  } catch {
    return false
  }
  if (!decoded || posix.normalize(decoded) !== decoded || /[?#\u0000-\u001f\u007f]/.test(decoded)) return false
  const segments = decoded.split('/').slice(1)
  if (segments.length < 2 || !['images', 'assets'].includes(segments[0])) return false
  if (segments.some((segment) => !segment || segment === '.' || segment === '..'
    || !/^[\p{L}\p{N}._~!$&'()*+,;=:@ -]+$/u.test(segment))) return false
  return /\.(?:avif|gif|jpe?g|png|webp)$/i.test(segments.at(-1) ?? '')
}

const safePublishedImageUrl = (value: unknown) => typeof value === 'string'
  && (safeOwnedMediaUrl(value) || safeLegacyImageUrl(value))

export const legacyPublishedBlocks = (blocks: unknown): unknown[] => {
  if (!Array.isArray(blocks)) return []
  return blocks.filter((candidate) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
    const block = candidate as Record<string, unknown>
    return block.type !== 'image' || safePublishedImageUrl(block.url)
  })
}

export const toAdminContentActor = (accountId: string, account?: ContentActorRecord): AdminContentActor => {
  if (accountId === RECRUITMENT_AUTOMATION_ACTOR_ID || !account) {
    return { type: 'system', accountId: null, username: null, displayName: 'System' }
  }
  return {
    type: 'account', accountId: account.id, username: account.username, displayName: account.person.name,
  }
}

export const toAdminContent = (document: AdminContentProjection, createdBy: AdminContentActor) => ({
  id: document.id,
  publicId: document.publicId,
  centerId: document.centerId,
  slug: document.slug,
  kind: document.kind.toLowerCase(),
  status: document.status.toLowerCase(),
  version: document.version,
  createdBy,
  createdAt: document.createdAt.toISOString(),
  updatedAt: document.updatedAt.toISOString(),
  workingRevision: document.workingRevision && {
    revisionNumber: document.workingRevision.revisionNumber,
    title: document.workingRevision.title,
    summary: document.workingRevision.summary,
    tag: document.workingRevision.tag,
    internalTarget: document.workingRevision.internalTarget,
    expiresAt: document.workingRevision.expiresAt?.toISOString() ?? null,
    blocks: document.workingRevision.blocks,
    internalNote: document.workingRevision.internalNote,
  },
  publishedRevisionNumber: document.publishedRevision?.revisionNumber ?? null,
  rejectionReason: document.rejectionReason,
  publishedAt: document.publishedAt?.toISOString() ?? null,
  offlineAt: document.offlineAt?.toISOString() ?? null,
  offlineReason: document.offlineReason,
})

export const toAdminContentSummary = (
  document: AdminContentSummaryProjection,
  createdBy: AdminContentActor,
) => ({
  id: document.id,
  publicId: document.publicId,
  centerId: document.centerId,
  slug: document.slug,
  kind: document.kind.toLowerCase(),
  status: document.status.toLowerCase(),
  version: document.version,
  workingRevisionNumber: document.workingRevision.revisionNumber,
  title: document.workingRevision.title,
  summary: document.workingRevision.summary,
  createdBy,
  createdAt: document.createdAt.toISOString(),
  updatedAt: document.updatedAt.toISOString(),
  publishedAt: document.publishedAt?.toISOString() ?? null,
  offlineAt: document.offlineAt?.toISOString() ?? null,
})

export const toPublicContent = (document: ContentWithPublishedRevision) => {
  const revision = document.publishedRevision
  if (!revision) return null
  return {
    slug: document.slug,
    kind: document.kind.toLowerCase(),
    title: revision.title,
    summary: revision.summary,
    tag: revision.tag,
    expiresAt: revision.expiresAt?.toISOString() ?? null,
    blocks: legacyPublishedBlocks(revision.publishedBlocks ?? revision.blocks),
    publishedAt: document.publishedAt?.toISOString() ?? null,
  }
}
