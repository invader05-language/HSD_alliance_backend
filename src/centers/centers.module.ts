import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { OrganizationAdminController } from './organization-admin.controller'
import { OrganizationService } from './organization.service'
import { PublicCentersController } from './public-centers.controller'
import { CentersService } from './centers.service'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [PublicCentersController, OrganizationAdminController],
  providers: [CentersService, OrganizationService],
})
export class CentersModule {}
