import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { MediaModule } from '../media/media.module'
import { StorageModule } from '../storage/storage.module'
import { UploadsController } from './uploads.controller'
import { UploadsService } from './uploads.service'

@Module({ imports: [AuthModule, AuditModule, StorageModule, MediaModule], controllers: [UploadsController], providers: [UploadsService], exports: [UploadsService] })
export class UploadsModule {}
