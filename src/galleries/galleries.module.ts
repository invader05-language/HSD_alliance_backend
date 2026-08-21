import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { MediaModule } from '../media/media.module'
import { GalleriesAdminController } from './galleries-admin.controller'
import { GalleriesPublicController } from './galleries-public.controller'
import { GalleriesService } from './galleries.service'
@Module({ imports: [AuthModule, AuditModule, MediaModule], controllers: [GalleriesAdminController, GalleriesPublicController], providers: [GalleriesService] }) export class GalleriesModule {}
