import { Inject, Injectable } from '@nestjs/common'
import { AccountStatus, AdminLevel, MediaKind, Prisma, UploadStatus } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { MEDIA_SCANNER_PORT, type MediaScannerPort } from '../media/media-scanner.port'
import { PrismaService } from '../prisma/prisma.service'
import { OBJECT_STORAGE_PORT, type ObjectStoragePort, type StoredObjectResult } from '../storage/object-storage.port'
import type { CompleteUploadDto, CreateUploadIntentDto } from './dto/upload.dto'
import type { ListAdminUploadsDto } from './dto/list-admin-uploads.dto'
import type { CreateMemberAvatarUploadIntentDto } from '../members/dto/member-avatar-upload.dto'

interface Actor { id: string; requestId: string }
const limits = { image: 10 * 1024 * 1024, video: 200 * 1024 * 1024 } as const
const mimeByKind = { image: ['image/jpeg', 'image/png', 'image/webp'], video: ['video/mp4', 'video/webm'] } as const
const uploadActorSelect = {
  id: true,
  username: true,
  person: { select: { name: true } },
} satisfies Prisma.AccountSelect

const uploadMetadataSelect = {
  id: true,
  centerId: true,
  createdByAccountId: true,
  fileName: true,
  declaredMimeType: true,
  declaredByteSize: true,
  kind: true,
  status: true,
  version: true,
  expiresAt: true,
  failureCode: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: uploadActorSelect },
} satisfies Prisma.UploadSelect

const uploadCompletionSelect = {
  purpose: true,
  groupCodeBatchId: true,
  groupCodeRound: true,
  id: true,
  centerId: true,
  createdByAccountId: true,
  declaredMimeType: true,
  declaredByteSize: true,
  checksumSha256: true,
  kind: true,
  status: true,
  version: true,
  objectKey: true,
  storageUploadId: true,
  expiresAt: true,
} satisfies Prisma.UploadSelect

type UploadMetadataProjection = Prisma.UploadGetPayload<{ select: typeof uploadMetadataSelect }>
type UploadCompletionProjection = Prisma.UploadGetPayload<{ select: typeof uploadCompletionSelect }>
type UploadAccessActor = { adminLevel: AdminLevel; adminCenterId: string | null }
type MemberAvatarActor = { id: string; personId: string; requestId: string }

@Injectable()
export class UploadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort,
    @Inject(MEDIA_SCANNER_PORT) private readonly scanner: MediaScannerPort,
  ) {}

  async createIntent(actor: Actor, input: CreateUploadIntentDto) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    this.validateIntentInput(input)
    await this.requireScope(this.prisma, actor.id, input.centerId)
    return this.createIntentRecord(actor, input, (tx) => this.requireScope(tx, actor.id, input.centerId))
  }

  async createMemberAvatarIntent(actor: MemberAvatarActor, input: CreateMemberAvatarUploadIntentDto) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    if (input.byteSize > 5 * 1024 * 1024) throw new DomainError('MEMBER_AVATAR_SIZE_LIMIT_EXCEEDED', 'Avatar upload exceeds the 5 MiB size limit', 413)
    const centerId = await this.resolveMemberAvatarCenter(actor, input.centerId)
    const normalized: CreateUploadIntentDto = { ...input, centerId }
    this.validateIntentInput(normalized)
    return this.createIntentRecord(actor, normalized, (tx) => this.requireMemberAvatarScope(tx, actor, centerId, input.centerId))
  }

  async createGroupCodeIntent(actor: Actor, input: CreateUploadIntentDto, batchId: string, round: number) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    if (input.kind !== 'image' || input.byteSize > 5 * 1024 * 1024) throw new DomainError('UPLOAD_SIZE_LIMIT_EXCEEDED', 'Group code must be an image no larger than 5 MiB', 413)
    this.validateIntentInput(input)
    return this.createIntentRecord(actor, input, tx => this.requireScope(tx, actor.id, input.centerId), { purpose: 'ASSESSMENT_GROUP_CODE', groupCodeBatchId: batchId, groupCodeRound: round })
  }

  private validateIntentInput(input: CreateUploadIntentDto) {
    if (!mimeByKind[input.kind].includes(input.mimeType as never)) {
      throw new DomainError('UPLOAD_MIME_NOT_ALLOWED', 'Upload MIME type is not allowed', 422)
    }
    if (input.byteSize > limits[input.kind]) throw new DomainError('UPLOAD_SIZE_LIMIT_EXCEEDED', 'Upload exceeds size limit', 413)
  }

  private async createIntentRecord(
    actor: Actor | MemberAvatarActor,
    input: CreateUploadIntentDto,
    authorize: (tx: Prisma.TransactionClient) => Promise<void>,
    context: { purpose: string; groupCodeBatchId: string; groupCodeRound: number } | undefined = undefined,
  ) {
    const ttl = process.env.NODE_ENV === 'test'
      ? Math.max(0, Number(process.env.UPLOAD_INTENT_TTL_SECONDS ?? 900))
      : Math.max(60, Number(process.env.UPLOAD_INTENT_TTL_SECONDS ?? 900))
    const expiresAt = new Date(Date.now() + ttl * 1000)
    const intent = await this.storage.createMultipartIntent({
      centerId: input.centerId, fileName: input.fileName, mimeType: input.mimeType,
      byteSize: input.byteSize, checksumSha256: input.checksumSha256, expiresAt,
      ...(context ? { privateOnly: true } : {}),
    })
    const saved = await this.prisma.$transaction(async (tx) => {
      await authorize(tx)
      const upload = await tx.upload.create({
        data: {
          centerId: input.centerId, createdByAccountId: actor.id, fileName: input.fileName,
          declaredMimeType: input.mimeType, declaredByteSize: input.byteSize,
          checksumSha256: input.checksumSha256, kind: input.kind === 'image' ? MediaKind.IMAGE : MediaKind.VIDEO,
          objectKey: intent.objectKey, storageUploadId: intent.storageUploadId, expiresAt,
          ...context,
        },
        select: uploadMetadataSelect,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'upload.intent.created',
        targetType: 'Upload', targetId: upload.id,
        after: { centerId: upload.centerId, kind: input.kind, status: 'uploading', version: upload.version },
        requestId: actor.requestId,
      })
      return upload
    })
    return this.response(saved, { url: intent.uploadUrl, headers: intent.uploadHeaders })
  }

  async complete(actor: Actor, uploadId: string, input: CompleteUploadDto) {
    return this.completeUpload(actor, uploadId, input, () => this.visibleUploadForCompletion(actor.id, uploadId))
  }

  async completeMemberAvatar(actor: MemberAvatarActor, uploadId: string, input: CompleteUploadDto) {
    const completed = await this.completeUpload(actor, uploadId, input, () => this.visibleMemberAvatarUploadForCompletion(actor, uploadId))
    const asset = await this.prisma.mediaAsset.findUnique({ where: { uploadId }, select: { id: true } })
    if (!asset) throw new DomainError('MEDIA_NOT_READY', 'Avatar media is not ready', 422)
    return { ...completed, assetId: asset.id }
  }

  private async completeUpload(
    actor: Actor | MemberAvatarActor,
    uploadId: string,
    input: CompleteUploadDto,
    resolveUpload: () => Promise<UploadCompletionProjection>,
  ) {
    const upload = await resolveUpload()
    if (upload.version !== input.expectedVersion) throw this.versionConflict()
    if (upload.status !== UploadStatus.UPLOADING) throw new DomainError('UPLOAD_INVALID_STATE', 'Upload cannot be completed', 422)
    if (upload.expiresAt <= new Date()) {
      await this.markFailed(actor, upload, UploadStatus.UPLOADING, UploadStatus.EXPIRED, 'UPLOAD_INTENT_EXPIRED')
      throw new DomainError('UPLOAD_INTENT_EXPIRED', 'Upload intent expired', 410)
    }

    const claimed = await this.prisma.upload.updateMany({
      where: { id: upload.id, version: upload.version, status: UploadStatus.UPLOADING },
      data: { status: UploadStatus.PROCESSING },
    })
    if (claimed.count !== 1) throw this.versionConflict()

    let stored: StoredObjectResult
    try {
      stored = await this.storage.completeMultipart({
        storageUploadId: upload.storageUploadId, objectKey: upload.objectKey,
        parts: input.parts,
        expectedByteSize: upload.declaredByteSize,
        expectedChecksumSha256: upload.checksumSha256,
        expectedMimeType: upload.declaredMimeType,
        ...(upload.purpose === 'ASSESSMENT_GROUP_CODE' ? { privateOnly: true } : {}),
        maximumByteSize: upload.kind === MediaKind.IMAGE ? limits.image : limits.video,
        testContentBase64: input.testContentBase64,
      })
      this.assertIntegrity(upload, stored)
      if (upload.purpose === 'ASSESSMENT_GROUP_CODE' && !stored.safeObjectKey.startsWith('private/verified/')) throw new DomainError('PRIVATE_STORAGE_REQUIRED', 'Storage bridge must support private group codes', 503)
      await this.scanner.assertClean(stored)
    } catch (error) {
      const domain = error instanceof DomainError ? error : new DomainError('UPLOAD_PROCESSING_FAILED', 'Upload processing failed', 503)
      const failed = await this.markFailed(actor, upload, UploadStatus.PROCESSING, UploadStatus.FAILED, domain.code)
      if (!failed) throw this.versionConflict()
      throw domain
    }

    return this.prisma.$transaction(async (tx) => {
      if (upload.purpose === 'ASSESSMENT_GROUP_CODE') await this.requireScope(tx, actor.id, upload.centerId)
      const current = await tx.upload.findUniqueOrThrow({
        where: { id: upload.id }, select: { version: true, status: true },
      })
      if (current.version !== upload.version || current.status !== UploadStatus.PROCESSING) throw this.versionConflict()
      await tx.mediaAsset.create({
        data: {
          uploadId: upload.id, centerId: upload.centerId, kind: upload.kind,
          mimeType: stored.detectedMimeType, byteSize: stored.byteSize, checksumSha256: stored.checksumSha256,
          objectKey: upload.objectKey, safeObjectKey: stored.safeObjectKey,
          thumbnailObjectKey: stored.thumbnailObjectKey, status: 'READY',
          purpose: upload.purpose,
        },
      })
      const saved = await tx.upload.update({
        where: { id: upload.id },
        data: { status: UploadStatus.READY, version: { increment: 1 }, completedAt: new Date(), failureCode: null },
        select: uploadMetadataSelect,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'upload.completed',
        targetType: 'Upload', targetId: upload.id,
        before: { status: 'uploading', version: upload.version },
        after: { status: 'ready', version: saved.version }, requestId: actor.requestId,
      })
      return this.response(saved)
    })
  }

  async get(actorId: string, uploadId: string) {
    return this.response(await this.visibleUploadMetadata(actorId, uploadId))
  }

  async list(actorId: string, query: ListAdminUploadsDto) {
    const actor = await readLiveAdmin(this.prisma, actorId)
    if (actor.adminLevel !== AdminLevel.OWNER && query.centerId && query.centerId !== actor.adminCenterId) {
      throw this.forbidden()
    }
    const q = query.q?.trim()
    const where: Prisma.UploadWhereInput = {
      centerId: actor.adminLevel === AdminLevel.OWNER ? query.centerId : actor.adminCenterId!,
      ...(actor.adminLevel === AdminLevel.OWNER ? {} : { createdByAccountId: actorId }),
      ...(query.status ? { status: query.status.toUpperCase() as UploadStatus } : {}),
      ...(query.kind ? { kind: query.kind.toUpperCase() as MediaKind } : {}),
      ...(q ? { fileName: { contains: q, mode: 'insensitive' } } : {}),
    }
    const [total, uploads] = await this.prisma.$transaction([
      this.prisma.upload.count({ where }),
      this.prisma.upload.findMany({
        where,
        select: uploadMetadataSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    return { page: query.page, pageSize: query.pageSize, total, items: uploads.map((upload) => this.response(upload)) }
  }

  async privatePreview(actorId: string, uploadId: string, thumbnail = false) {
    const upload = await this.visibleUploadMetadata(actorId, uploadId)
    if (upload.status !== UploadStatus.READY) throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
    const asset = await this.prisma.mediaAsset.findUnique({ where: { uploadId: upload.id } })
    if (!asset || asset.status !== 'READY') throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
    return this.storage.readObject(thumbnail ? asset.thumbnailObjectKey ?? asset.safeObjectKey : asset.safeObjectKey)
  }

  private assertIntegrity(upload: UploadCompletionProjection, stored: StoredObjectResult) {
    if (stored.detectedMimeType !== upload.declaredMimeType) {
      throw new DomainError('UPLOAD_MIME_MISMATCH', 'Upload content does not match declared MIME type', 422)
    }
    if (stored.byteSize !== upload.declaredByteSize || stored.checksumSha256 !== upload.checksumSha256) {
      throw new DomainError('UPLOAD_CHECKSUM_MISMATCH', 'Upload checksum or size does not match', 422)
    }
  }

  private async liveUploadActor(actorId: string): Promise<UploadAccessActor> {
    const actor = await this.prisma.account.findUnique({ where: { id: actorId }, select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true } })
    if (!actor || actor.status !== AccountStatus.ENABLED || actor.mustChangePassword || actor.adminLevel === AdminLevel.MEMBER) throw this.forbidden()
    return actor
  }

  private async requireMemberAvatarScope(
    tx: Prisma.TransactionClient | PrismaService,
    actor: MemberAvatarActor,
    centerId: string,
    requestedCenterId?: string,
  ) {
    const account = await tx.account.findUnique({
      where: { id: actor.id },
      select: { personId: true, status: true, adminLevel: true, mustChangePassword: true },
    })
    const person = await tx.person.findUnique({
      where: { id: actor.personId },
      select: { status: true, membership: { select: { centerId: true, endedAt: true, center: { select: { active: true } } } } },
    })
    const center = await tx.center.findUnique({ where: { id: centerId }, select: { active: true } })
    if (!account || account.personId !== actor.personId || account.status !== AccountStatus.ENABLED
      || account.mustChangePassword || ![AdminLevel.MEMBER, AdminLevel.ADMIN, AdminLevel.OWNER].includes(account.adminLevel) || !person
      || (person.status !== 'PREPARATORY' && person.status !== 'FORMAL_MEMBER') || !center?.active) {
      throw this.forbidden()
    }
    if (person.membership && (person.membership.endedAt || !person.membership.center.active || person.membership.centerId !== centerId
      || (requestedCenterId !== undefined && requestedCenterId !== person.membership.centerId))) {
      throw this.forbidden()
    }
  }

  private async resolveMemberAvatarCenter(actor: MemberAvatarActor, requestedCenterId?: string): Promise<string> {
    const account = await this.prisma.account.findUnique({ where: { id: actor.id }, select: { personId: true, status: true, adminLevel: true, mustChangePassword: true } })
    const person = await this.prisma.person.findUnique({
      where: { id: actor.personId },
      select: { status: true, membership: { select: { centerId: true, endedAt: true, center: { select: { active: true } } } } },
    })
    if (!account || account.personId !== actor.personId || account.status !== AccountStatus.ENABLED
      || account.mustChangePassword || ![AdminLevel.MEMBER, AdminLevel.ADMIN, AdminLevel.OWNER].includes(account.adminLevel) || !person
      || (person.status !== 'PREPARATORY' && person.status !== 'FORMAL_MEMBER')) throw this.forbidden()

    if (person.membership && !person.membership.endedAt && person.membership.center.active) {
      if (requestedCenterId !== undefined && requestedCenterId !== person.membership.centerId) throw this.forbidden()
      return person.membership.centerId
    }
    if (person.status !== 'PREPARATORY') throw this.forbidden()
    const center = await this.prisma.center.findFirst({
      where: { active: true }, orderBy: [{ slug: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], select: { id: true },
    })
    if (!center) throw new DomainError('AVATAR_CENTER_REQUIRED', 'An active center is required for avatar upload', 503)
    return center.id
  }

  private async visibleMemberAvatarUploadForCompletion(actor: MemberAvatarActor, uploadId: string) {
    const upload = await this.prisma.upload.findUnique({ where: { id: uploadId }, select: uploadCompletionSelect })
    if (!upload || upload.purpose !== null || upload.createdByAccountId !== actor.id || upload.kind !== MediaKind.IMAGE) {
      throw new DomainError('UPLOAD_NOT_FOUND', 'Upload not found', 404)
    }
    await this.requireMemberAvatarScope(this.prisma, actor, upload.centerId)
    return upload
  }

  private assertVisibleUpload<T extends { centerId: string; createdByAccountId: string }>(
    actor: UploadAccessActor,
    actorId: string,
    upload: T | null,
  ): asserts upload is T {
    if (!upload || (actor.adminLevel !== AdminLevel.OWNER && (actor.adminCenterId !== upload.centerId || upload.createdByAccountId !== actorId))) {
      throw new DomainError('UPLOAD_NOT_FOUND', 'Upload not found', 404)
    }
  }

  private async visibleUploadMetadata(actorId: string, uploadId: string) {
    const actor = await this.liveUploadActor(actorId)
    const upload = await this.prisma.upload.findUnique({
      where: { id: uploadId }, select: uploadMetadataSelect,
    })
    this.assertVisibleUpload(actor, actorId, upload)
    return upload
  }

  private async visibleUploadForCompletion(actorId: string, uploadId: string) {
    const actor = await this.liveUploadActor(actorId)
    const upload = await this.prisma.upload.findUnique({
      where: { id: uploadId }, select: uploadCompletionSelect,
    })
    this.assertVisibleUpload(actor, actorId, upload)
    return upload
  }

  private async requireScope(tx: Prisma.TransactionClient | PrismaService, actorId: string, centerId: string) {
    const [account, center] = await Promise.all([
      tx.account.findUnique({ where: { id: actorId }, select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true } }),
      tx.center.findUnique({ where: { id: centerId }, select: { id: true } }),
    ])
    if (!center || !account || account.status !== AccountStatus.ENABLED || account.mustChangePassword || account.adminLevel === AdminLevel.MEMBER) throw this.forbidden()
    if (account.adminLevel !== AdminLevel.OWNER && account.adminCenterId !== centerId) throw this.forbidden()
  }

  private async markFailed(actor: Actor, upload: Pick<UploadCompletionProjection, 'id' | 'version'>, expectedStatus: UploadStatus, status: UploadStatus, failureCode: string) {
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.upload.updateMany({
        where: { id: upload.id, version: upload.version, status: expectedStatus },
        data: { status, failureCode, version: { increment: 1 } },
      })
      if (changed.count !== 1) return false
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: status === UploadStatus.EXPIRED ? 'upload.expired' : 'upload.failed',
        targetType: 'Upload', targetId: upload.id, before: { status: expectedStatus.toLowerCase(), version: upload.version },
        after: { status: status.toLowerCase(), version: upload.version + 1, failureCode }, requestId: actor.requestId,
      })
      return true
    })
  }

  private response(upload: UploadMetadataProjection, destination?: { url: string; headers: Record<string, string> }) {
    return {
      id: upload.id, centerId: upload.centerId,
      createdBy: { id: upload.createdBy.id, username: upload.createdBy.username, displayName: upload.createdBy.person.name },
      fileName: upload.fileName, mimeType: upload.declaredMimeType, byteSize: upload.declaredByteSize,
      kind: upload.kind.toLowerCase(), status: upload.status.toLowerCase(), version: upload.version,
      expiresAt: upload.expiresAt.toISOString(), failureCode: upload.failureCode ?? null,
      completedAt: upload.completedAt?.toISOString() ?? null,
      createdAt: upload.createdAt.toISOString(), updatedAt: upload.updatedAt.toISOString(),
      ...(destination ? { upload: destination } : {}),
    }
  }

  private versionConflict() { return new DomainError('UPLOAD_VERSION_CONFLICT', 'Upload changed; refresh and retry', 409) }
  private forbidden() { return new DomainError('PORTAL_CONTENT_PERMISSION_REQUIRED', 'Upload permission is required', 403) }
}
