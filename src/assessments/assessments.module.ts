import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AuditModule } from '../audit/audit.module'
import { AssessmentsAdminController } from './assessments-admin.controller'
import { AssessmentsMemberController } from './assessments-member.controller'
import { AssessmentsService } from './assessments.service'
import { UploadsModule } from '../uploads/uploads.module'
import { StorageModule } from '../storage/storage.module'
import { RoundPublicationService } from './round-publication.service'
import { RoundGroupCodeService } from './round-group-code.service'
import { MemberStageResultsService } from './member-stage-results.service'
import { RoundGroupCodeAdminController } from './round-group-code-admin.controller'

@Module({
  imports: [AuthModule, AuditModule, UploadsModule, StorageModule],
  controllers: [AssessmentsAdminController, AssessmentsMemberController, RoundGroupCodeAdminController],
  providers: [AssessmentsService, RoundPublicationService, RoundGroupCodeService, MemberStageResultsService],
  exports: [AssessmentsService],
})
export class AssessmentsModule {}
