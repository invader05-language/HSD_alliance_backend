import { Injectable } from '@nestjs/common'
import { Readable } from 'node:stream'
import { DomainError } from '../common/errors/domain-error'
import type { CompleteUploadInput, ObjectStoragePort, UploadIntentInput } from './object-storage.port'

/** Isolated fail-closed boundary to a SigV4-capable S3 multipart signing bridge. */
@Injectable()
export class S3CompatibleObjectStorageAdapter implements ObjectStoragePort {
  async createMultipartIntent(input: UploadIntentInput) {
    return this.request('/multipart-intents', input)
  }

  async completeMultipart(input: CompleteUploadInput) {
    const { testContentBase64: _testOnly, ...safeInput } = input
    return this.request('/multipart-completions', safeInput)
  }

  async createReadUrl(objectKey: string, ttlSeconds: number): Promise<string> {
    const result = await this.request('/read-urls', { objectKey, ttlSeconds: Math.min(60, ttlSeconds) })
    return result.url
  }

  async readObject(objectKey: string) {
    try {
      const response = await this.fetchBridge('/objects/stream', { objectKey })
      if (!response.ok || !response.body) throw await this.responseError(response)
      const mimeType = response.headers.get('content-type')
      const contentLength = Number(response.headers.get('content-length'))
      if (!mimeType || !Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > 200 * 1024 * 1024) {
        await response.body.cancel()
        throw this.unavailable()
      }
      return {
        stream: Readable.fromWeb(response.body as any), mimeType, contentLength,
        etag: response.headers.get('etag') ?? undefined,
        lastModified: response.headers.get('last-modified') ?? undefined,
      }
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw this.unavailable()
    }
  }

  private async request(path: string, body: unknown): Promise<any> {
    try {
      const response = await this.fetchBridge(path, body, AbortSignal.timeout(5_000))
      if (!response.ok) throw await this.responseError(response)
      return await response.json()
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw this.unavailable()
    }
  }

  private fetchBridge(path: string, body: unknown, signal?: AbortSignal) {
    const endpoint = process.env.OBJECT_STORAGE_BRIDGE_URL?.replace(/\/$/, '')
    if (!endpoint) throw this.unavailable()
    return fetch(`${endpoint}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.OBJECT_STORAGE_BRIDGE_TOKEN ?? ''}` },
      body: JSON.stringify(body),
      signal,
    })
  }

  private async responseError(response: Response) {
    let code: string | undefined
    try {
      const body = await response.json() as { detail?: { code?: string } | string }
      code = typeof body.detail === 'object' ? body.detail.code : undefined
    } catch {}
    if (code === 'UPLOAD_SIZE_LIMIT_EXCEEDED') return new DomainError(code, 'Upload exceeds size limit', 413)
    if (code === 'UPLOAD_MIME_MISMATCH') return new DomainError(code, 'Upload content does not match declared MIME type', 422)
    if (code === 'UPLOAD_CHECKSUM_MISMATCH') return new DomainError(code, 'Upload checksum or size does not match', 422)
    if (code === 'IMAGE_THUMBNAIL_FAILED') return new DomainError(code, 'Image thumbnail generation failed', 422)
    if (code === 'UPLOAD_IMAGE_INVALID') return new DomainError(code, 'Image cannot be decoded', 422)
    return this.unavailable()
  }

  private unavailable() {
    return new DomainError('OBJECT_STORAGE_UNAVAILABLE', 'Object storage is unavailable', 503)
  }
}
