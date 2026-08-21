import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { PortalAdminController } from './portal-admin.controller'
import { PortalPublicController } from './portal-public.controller'
import { PortalService } from './portal.service'
import { MediaModule } from '../media/media.module'

@Module({
  imports: [AuthModule, AuditModule, MediaModule],
  controllers: [PortalAdminController, PortalPublicController],
  providers: [PortalService],
})
export class PortalModule {}
