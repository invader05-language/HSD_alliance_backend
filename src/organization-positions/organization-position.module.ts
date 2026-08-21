import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { OrganizationPositionService } from './organization-position.service'
import { OrganizationPositionController } from './organization-position.controller'

@Module({
  imports: [AuthModule, AuditModule],
  controllers: [OrganizationPositionController],
  providers: [OrganizationPositionService],
  exports: [OrganizationPositionService],
})
export class OrganizationPositionModule {}
