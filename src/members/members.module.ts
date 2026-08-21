import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { PasswordService } from '../auth/password.service'
import { AuthModule } from '../auth/auth.module'
import { AdminMembersController } from './admin-members.controller'
import { MembersController } from './members.controller'
import { PublicMembersController } from './public-members.controller'
import { MembersService } from './members.service'

@Module({
  imports: [AuditModule, AuthModule],
  controllers: [MembersController, PublicMembersController, AdminMembersController],
  providers: [MembersService, PasswordService],
  exports: [MembersService],
})
export class MembersModule {}
