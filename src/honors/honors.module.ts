import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { HonorsAdminController } from './honors-admin.controller'
import { HonorsMemberController } from './honors-member.controller'
import { HonorsService } from './honors.service'

@Module({ imports: [AuthModule, AuditModule], controllers: [HonorsMemberController, HonorsAdminController], providers: [HonorsService] })
export class HonorsModule {}
