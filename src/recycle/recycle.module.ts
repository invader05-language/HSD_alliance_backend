import { Module } from '@nestjs/common'
import { AuditModule } from '../audit/audit.module'
import { AuthModule } from '../auth/auth.module'
import { RecycleController } from './recycle.controller'
import { RecycleService } from './recycle.service'

@Module({ imports: [AuthModule, AuditModule], controllers: [RecycleController], providers: [RecycleService] })
export class RecycleModule {}
