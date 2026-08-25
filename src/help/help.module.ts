import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { HelpAdminController } from './help-admin.controller'
import { HelpPublicController } from './help-public.controller'
import { HelpService } from './help.service'
import { HelpRetiredGuard } from './help-retired.guard'

@Module({ imports: [AuthModule, AuditModule], controllers: [HelpAdminController, HelpPublicController], providers: [HelpService, HelpRetiredGuard] })
export class HelpModule {}
