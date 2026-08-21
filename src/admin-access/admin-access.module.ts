import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { AdminAccessController, CenterLeadershipController, OwnerRoleController } from './admin-access.controller'
import { AdminAccessService } from './admin-access.service'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [AdminAccessController, OwnerRoleController, CenterLeadershipController],
  providers: [AdminAccessService],
})
export class AdminAccessModule {}
