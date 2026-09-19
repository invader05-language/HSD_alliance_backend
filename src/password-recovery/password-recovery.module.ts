import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { PrismaModule } from '../prisma/prisma.module'
import { PasswordRecoveryAdminController } from './password-recovery-admin.controller'
import { PasswordRecoveryPublicController } from './password-recovery-public.controller'
import { AccountPasswordResetService } from './account-password-reset.service'
import { PasswordRecoveryService } from './password-recovery.service'

@Module({
  imports: [PrismaModule, AuthModule, AuditModule],
  controllers: [PasswordRecoveryPublicController, PasswordRecoveryAdminController],
  providers: [PasswordRecoveryService, AccountPasswordResetService],
  exports: [PasswordRecoveryService, AccountPasswordResetService],
})
export class PasswordRecoveryModule {}
