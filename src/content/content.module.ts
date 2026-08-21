import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { ContentAdminController } from './content-admin.controller'
import { ContentPublicController } from './content-public.controller'
import { ContentService } from './content.service'
import { MediaModule } from '../media/media.module'

@Module({
  imports: [AuthModule, AuditModule, MediaModule],
  controllers: [ContentAdminController, ContentPublicController],
  providers: [ContentService],
  exports: [ContentService],
})
export class ContentModule {}
