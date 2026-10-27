import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { OutboxModule } from '../outbox/outbox.module'
import { RecruitmentAdminController } from './recruitment-admin.controller'
import { RecruitmentMemberController } from './recruitment-member.controller'
import { RecruitmentMyApplicationsController } from './recruitment-my-applications.controller'
import { RecruitmentPublicController } from './recruitment-public.controller'
import { RecruitmentService } from './recruitment.service'

@Module({
  imports: [AuthModule, AuditModule, OutboxModule],
  controllers: [RecruitmentPublicController, RecruitmentMemberController, RecruitmentMyApplicationsController, RecruitmentAdminController],
  providers: [RecruitmentService],
  exports: [RecruitmentService],
})
export class RecruitmentModule {}
