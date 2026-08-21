import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { S3CompatibleObjectStorageAdapter } from '../src/storage/s3-compatible-object-storage.adapter'

process.env.OBJECT_STORAGE_BRIDGE_URL = 'http://storage-bridge.test'
process.env.OBJECT_STORAGE_BRIDGE_TOKEN = 'test-token'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

async function collect(stream: Readable) {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

describe('S3 object storage bridge adapter', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('streams object bytes from the bridge without a base64 whole-object envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(png, {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': String(png.length) },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await new S3CompatibleObjectStorageAdapter().readObject('safe/opaque-token')

    expect(result).toMatchObject({ mimeType: 'image/png', contentLength: png.length })
    expect(result).not.toHaveProperty('bytes')
    expect(await collect(result.stream)).toEqual(png)
    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(String(init.body))).toEqual({ objectKey: 'safe/opaque-token' })
  })

  it('sends immutable expected length, checksum and maximum size to the completion bridge', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      objectKey: 'private/object', safeObjectKey: 'public/token', byteSize: png.length,
      checksumSha256: 'a'.repeat(64), detectedMimeType: 'image/png', sample: [...png],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await new S3CompatibleObjectStorageAdapter().completeMultipart({
      storageUploadId: 'upload', objectKey: 'private/object', parts: [],
      expectedByteSize: png.length, expectedChecksumSha256: 'a'.repeat(64), maximumByteSize: 10 * 1024 * 1024,
    } as any)

    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(String(init.body))).toEqual({
      storageUploadId: 'upload', objectKey: 'private/object', parts: [],
      expectedByteSize: png.length, expectedChecksumSha256: 'a'.repeat(64), maximumByteSize: 10 * 1024 * 1024,
    })
  })

  it('maps a streaming bridge connection failure to the stable fail-closed storage error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')))

    await expect(new S3CompatibleObjectStorageAdapter().readObject('safe/opaque-token'))
      .rejects.toMatchObject({ code: 'OBJECT_STORAGE_UNAVAILABLE', status: 503 })
  })
})
