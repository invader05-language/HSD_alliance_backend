import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { LoginPolicyService } from './login-policy.service'

@Injectable()
export class LoginPolicyCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LoginPolicyCleanupService.name)
  private timer?: ReturnType<typeof setInterval>

  constructor(private readonly policy: LoginPolicyService) {}

  onModuleInit(): void {
    if (!this.policy.isV2Enabled()) return
    this.timer = setInterval(() => {
      void this.policy.cleanupExpired(new Date()).catch(() => {
        this.logger.warn('V2 login policy expiry cleanup unavailable')
      })
    }, 60_000)
    this.timer.unref()
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer)
  }
}
