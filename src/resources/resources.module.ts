import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { MediaModule } from '../media/media.module'
import { ResourcesAdminController } from './resources-admin.controller'
import { ResourcesPublicController } from './resources-public.controller'
import { ResourcesService } from './resources.service'

@Module({ imports: [AuthModule, AuditModule, MediaModule], controllers: [ResourcesAdminController, ResourcesPublicController], providers: [ResourcesService] })
export class ResourcesModule {}
