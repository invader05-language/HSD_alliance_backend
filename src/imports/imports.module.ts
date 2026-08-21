import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { MembersModule } from '../members/members.module'
import { PreparatoryMemberImportController } from './preparatory-member-import.controller'
import { PreparatoryMemberImportService } from './preparatory-member-import.service'

@Module({
  imports: [AuthModule, MembersModule],
  controllers: [PreparatoryMemberImportController],
  providers: [PreparatoryMemberImportService],
})
export class ImportsModule {}
