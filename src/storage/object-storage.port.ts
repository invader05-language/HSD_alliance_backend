import type { Readable } from 'node:stream'

export interface UploadIntentInput {
  privateOnly?: boolean
  centerId: string
  fileName: string
  mimeType: string
  byteSize: number
  checksumSha256: string
  expiresAt: Date
}

export interface UploadIntentResult {
  storageUploadId: string
  objectKey: string
  uploadUrl: string
  uploadHeaders: Record<string, string>
}

export interface CompleteUploadInput {
  privateOnly?: boolean
  storageUploadId: string
  objectKey: string
  parts: Array<{ partNumber: number; etag: string }>
  expectedByteSize: number
  expectedChecksumSha256: string
  expectedMimeType: string
  maximumByteSize: number
  testContentBase64?: string
}

export interface StoredObjectResult {
  objectKey: string
  safeObjectKey: string
  thumbnailObjectKey?: string
  byteSize: number
  checksumSha256: string
  detectedMimeType: string
  sample: Uint8Array
}

export interface StoredObjectStream {
  stream: Readable
  mimeType: string
  contentLength: number
  etag?: string
  lastModified?: string
}

export interface ObjectStoragePort {
  createMultipartIntent(input: UploadIntentInput): Promise<UploadIntentResult>
  completeMultipart(input: CompleteUploadInput): Promise<StoredObjectResult>
  createReadUrl(objectKey: string, ttlSeconds: number): Promise<string>
  readObject(objectKey: string): Promise<StoredObjectStream>
}

export const OBJECT_STORAGE_PORT = Symbol('OBJECT_STORAGE_PORT')
