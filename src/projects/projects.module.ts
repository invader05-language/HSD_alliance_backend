import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { MediaModule } from '../media/media.module'
import { ProjectsAdminController } from './projects-admin.controller'
import { ProjectsPublicController } from './projects-public.controller'
import { ProjectsService } from './projects.service'

@Module({ imports: [AuthModule, AuditModule, MediaModule], controllers: [ProjectsAdminController, ProjectsPublicController], providers: [ProjectsService], exports: [ProjectsService] })
export class ProjectsModule {}
