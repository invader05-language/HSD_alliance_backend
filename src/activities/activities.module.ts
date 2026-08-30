import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { MediaModule } from '../media/media.module'
import { OutboxModule } from '../outbox/outbox.module'
import { RegistrationsModule } from '../registrations/registrations.module'
import { ActivitiesAdminController } from './activities-admin.controller'
import { ActivitiesPublicController } from './activities-public.controller'
import { ActivitiesService } from './activities.service'
@Module({ imports: [AuthModule, AuditModule, MediaModule, OutboxModule, RegistrationsModule], controllers: [ActivitiesAdminController, ActivitiesPublicController], providers: [ActivitiesService], exports: [ActivitiesService] })
export class ActivitiesModule {}
