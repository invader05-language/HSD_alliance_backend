import { Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AuditModule } from '../audit/audit.module'
import { AuthService } from './auth.service'
import { AuthController } from './auth.controller'
import { LoginDiagnosticsService } from './login-diagnostics.service'
import { LoginPolicyService, PrismaLoginPolicyStateStore } from './login-policy.service'
import { LoginCapacityService } from './login-capacity.service'
import { LoginPolicyCleanupService } from './login-policy-cleanup.service'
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
    PrismaLoginPolicyStateStore,
    LoginPolicyCleanupService,
    {
      provide: LoginPolicyService,
      inject: [PrismaLoginPolicyStateStore, ConfigService],
      useFactory: (store: PrismaLoginPolicyStateStore, config: ConfigService) => new LoginPolicyService(store, config),
    },
    {
      provide: LoginCapacityService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => new LoginCapacityService({
        maxConcurrent: Number(config.get('AUTH_VERIFY_MAX_CONCURRENT') ?? 2),
        maxWaiters: Number(config.get('AUTH_VERIFY_MAX_WAITERS') ?? 8),
        maxWaitMs: Number(config.get('AUTH_VERIFY_MAX_WAIT_MS') ?? 2_000),
      }),
    },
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
  exports: [PasswordService, SessionService, LoginDiagnosticsService, LoginPolicyService, LoginCapacityService, AuthService, SessionGuard, AdminGuard, CapabilityGuard, OwnerGuard],
})
export class AuthModule {}
