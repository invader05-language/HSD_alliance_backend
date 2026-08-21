import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthService } from './auth.service'
import { AuthController } from './auth.controller'
import { AdminGuard } from './guards/admin.guard'
import { CapabilityGuard } from './guards/capability.guard'
import { OwnerGuard } from './guards/owner.guard'
import { PasswordService } from './password.service'
import { SessionGuard } from './guards/session.guard'
import { SessionService } from './session.service'

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [PasswordService, SessionService, AuthService, SessionGuard, AdminGuard, CapabilityGuard, OwnerGuard],
  exports: [PasswordService, SessionService, AuthService, SessionGuard, AdminGuard, CapabilityGuard, OwnerGuard],
})
export class AuthModule {}
