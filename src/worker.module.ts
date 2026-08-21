import { Module } from '@nestjs/common'
import { OutboxModule } from './outbox/outbox.module'
import { PrismaModule } from './prisma/prisma.module'

@Module({
  imports: [PrismaModule, OutboxModule],
})
export class WorkerModule {}
