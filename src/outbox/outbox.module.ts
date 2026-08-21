import { Module } from '@nestjs/common'
import { ContentModule } from '../content/content.module'
import { OutboxService } from './outbox.service'
import { OutboxWorker } from './outbox.worker'

@Module({
  imports: [ContentModule],
  providers: [OutboxService, OutboxWorker],
  exports: [OutboxService, OutboxWorker],
})
export class OutboxModule {}
