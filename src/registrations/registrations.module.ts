import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { RegistrationsAdminController } from './registrations-admin.controller'
import { RegistrationsMemberController } from './registrations-member.controller'
import { RegistrationsService } from './registrations.service'
import { RegistrationTemplateService } from './registration-template.service'
@Module({ imports: [AuthModule, AuditModule], controllers: [RegistrationsMemberController, RegistrationsAdminController], providers: [RegistrationsService, RegistrationTemplateService], exports: [RegistrationsService, RegistrationTemplateService] })
export class RegistrationsModule {}
