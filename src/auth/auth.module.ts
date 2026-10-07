import { Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AuditModule } from '../audit/audit.module'
import { AuthService } from './auth.service'
import { AuthController } from './auth.controller'
import { LoginDiagnosticsService } from './login-diagnostics.service'
import { AdminGuard } from './guards/admin.guard'
import { CapabilityGuard } from './guards/capability.guard'
import { OwnerGuard } from './guards/owner.guard'
import { PasswordService } from './password.service'
import { SessionGuard } from './guards/session.guard'
import { SessionService } from './session.service'

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [
    PasswordService,
    SessionService,
    {
      provide: LoginDiagnosticsService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => new LoginDiagnosticsService(config),
    },
    AuthService,
    SessionGuard,
    AdminGuard,
    CapabilityGuard,
    OwnerGuard,
  ],
  exports: [PasswordService, SessionService, LoginDiagnosticsService, AuthService, SessionGuard, AdminGuard, CapabilityGuard, OwnerGuard],
})
export class AuthModule {}
