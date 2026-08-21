import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AuditModule } from '../audit/audit.module'
import { GrowthMemberController } from './growth-member.controller'
import { GrowthService } from './growth.service'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [GrowthMemberController],
  providers: [GrowthService],
})
export class GrowthModule {}
