import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AuditAdminController } from './audit-admin.controller'
import { AuditModule } from './audit.module'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [AuditAdminController],
})
export class AuditAdminModule {}
