import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'
import type { CompleteUploadInput, ObjectStoragePort, StoredObjectResult, UploadIntentInput, UploadIntentResult } from './object-storage.port'

const detectedMimeType = (bytes: Uint8Array): string => {
  const hex = Buffer.from(bytes.subarray(0, 16)).toString('hex')
  if (hex.startsWith('89504e470d0a1a0a')) return 'image/png'
  if (hex.startsWith('ffd8ff')) return 'image/jpeg'
  if (hex.startsWith('52494646') && Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP') return 'image/webp'
  if (Buffer.from(bytes.subarray(4, 8)).toString() === 'ftyp') return 'video/mp4'
  if (hex.startsWith('1a45dfa3')) return 'video/webm'
  return 'application/octet-stream'
}

@Injectable()
export class MemoryObjectStorageAdapter implements ObjectStoragePort {
  private readonly intents = new Map<string, { objectKey: string }>()
  private readonly objects = new Map<string, Buffer>()

  async createMultipartIntent(input: UploadIntentInput): Promise<UploadIntentResult> {
    if (process.env.OBJECT_STORAGE_UNAVAILABLE === 'true') throw this.unavailable()
    const storageUploadId = randomUUID()
    const safeName = input.fileName.replace(/[^A-Za-z0-9._-]/g, '_').slice(-120)
    const objectKey = `private/${input.privateOnly ? 'group-codes/' : ''}${input.centerId}/${randomUUID()}/${safeName}`
    this.intents.set(storageUploadId, { objectKey })
    return {
      storageUploadId,
      objectKey,
      uploadUrl: `memory://uploads/${storageUploadId}`,
      uploadHeaders: { 'content-type': input.mimeType, 'x-content-sha256': input.checksumSha256 },
    }
  }

  async completeMultipart(input: CompleteUploadInput): Promise<StoredObjectResult> {
    if (process.env.OBJECT_STORAGE_UNAVAILABLE === 'true') throw this.unavailable()
    const intent = this.intents.get(input.storageUploadId)
    if (!intent || intent.objectKey !== input.objectKey) throw this.unavailable()
    if (process.env.NODE_ENV !== 'test' || !input.testContentBase64) {
      throw new DomainError('OBJECT_STORAGE_UNAVAILABLE', 'Test storage content is unavailable', 503)
    }
    const padding = input.testContentBase64.endsWith('==') ? 2 : input.testContentBase64.endsWith('=') ? 1 : 0
    const decodedByteSize = Math.floor(input.testContentBase64.length * 3 / 4) - padding
    if (decodedByteSize > input.maximumByteSize) {
      throw new DomainError('UPLOAD_SIZE_LIMIT_EXCEEDED', 'Upload exceeds size limit', 413)
    }
    const bytes = Buffer.from(input.testContentBase64, 'base64')
    const safeObjectKey = input.privateOnly ? input.objectKey.replace(/^private\//, 'private/verified/') : input.objectKey.replace(/^private\//, 'safe/')
    const thumbnailObjectKey = input.privateOnly ? undefined : `${safeObjectKey}.thumbnail`
    this.objects.set(input.objectKey, bytes)
    this.objects.set(safeObjectKey, Buffer.from(bytes))
    if (thumbnailObjectKey) this.objects.set(thumbnailObjectKey, Buffer.from(bytes))
    return {
      objectKey: input.objectKey,
      safeObjectKey,
      thumbnailObjectKey,
      byteSize: bytes.length,
      checksumSha256: createHash('sha256').update(bytes).digest('hex'),
      detectedMimeType: detectedMimeType(bytes),
      sample: bytes.subarray(0, 32),
    }
  }

  async createReadUrl(objectKey: string, ttlSeconds: number): Promise<string> {
    if (process.env.OBJECT_STORAGE_UNAVAILABLE === 'true' || !this.objects.has(objectKey)) throw this.unavailable()
    const ttl = Math.max(1, Math.min(60, ttlSeconds))
    return `memory://objects/${encodeURIComponent(objectKey)}?ttl=${ttl}`
  }

  async readObject(objectKey: string) {
    if (process.env.OBJECT_STORAGE_UNAVAILABLE === 'true') throw this.unavailable()
    const bytes = this.objects.get(objectKey)
    if (!bytes) throw this.unavailable()
    return {
      stream: Readable.from(bytes), mimeType: detectedMimeType(bytes), contentLength: bytes.length,
      etag: `"${createHash('sha256').update(bytes).digest('hex')}"`,
    }
  }

  private unavailable() {
    return new DomainError('OBJECT_STORAGE_UNAVAILABLE', 'Object storage is unavailable', 503)
  }
}
