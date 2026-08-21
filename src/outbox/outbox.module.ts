import { Module } from '@nestjs/common'
import { ContentModule } from '../content/content.module'
import { PrismaModule } from '../prisma/prisma.module'
import { OutboxService } from './outbox.service'
import { OutboxWorker } from './outbox.worker'

@Module({
  imports: [PrismaModule, ContentModule],
  providers: [OutboxService, OutboxWorker],
  exports: [OutboxService, OutboxWorker],
})
export class OutboxModule {}
