import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AuditModule } from '../audit/audit.module'
import { AssessmentsAdminController } from './assessments-admin.controller'
import { AssessmentsMemberController } from './assessments-member.controller'
import { AssessmentsService } from './assessments.service'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [AssessmentsAdminController, AssessmentsMemberController],
  providers: [AssessmentsService],
  exports: [AssessmentsService],
})
export class AssessmentsModule {}
