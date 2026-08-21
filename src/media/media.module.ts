import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { StorageModule } from '../storage/storage.module'
import { FailClosedMediaScannerAdapter } from './fail-closed-media-scanner.adapter'
import { MediaController, PublicMediaController } from './media.controller'
import { MEDIA_SCANNER_PORT } from './media-scanner.port'
import { MediaService } from './media.service'
import { ObjectStorageReader } from './object-storage-reader.service'

@Module({
  imports: [AuthModule, AuditModule, StorageModule],
  controllers: [MediaController, PublicMediaController],
  providers: [MediaService, ObjectStorageReader, FailClosedMediaScannerAdapter, { provide: MEDIA_SCANNER_PORT, useExisting: FailClosedMediaScannerAdapter }],
  exports: [MediaService, ObjectStorageReader, MEDIA_SCANNER_PORT],
})
export class MediaModule {}
