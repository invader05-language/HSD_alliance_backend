import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'
import type { MediaScannerPort } from './media-scanner.port'

@Injectable()
export class FailClosedMediaScannerAdapter implements MediaScannerPort {
  async assertClean(): Promise<void> {
    if (process.env.MEDIA_SCANNER_DRIVER === 'memory' && process.env.NODE_ENV === 'test') {
      if (process.env.MEDIA_SCANNER_UNAVAILABLE === 'true') throw this.unavailable()
      return
    }
    const endpoint = process.env.MEDIA_SCANNER_URL
    if (!endpoint) throw this.unavailable()
    try {
      const response = await fetch(endpoint, { method: 'GET', signal: AbortSignal.timeout(3_000) })
      if (!response.ok) throw new Error('scanner unavailable')
    } catch {
      throw this.unavailable()
    }
  }

  private unavailable() {
    return new DomainError('MEDIA_SCANNER_UNAVAILABLE', 'Media scanner is unavailable', 503)
  }
}
