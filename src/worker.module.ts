import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { OutboxModule } from './outbox/outbox.module'
import { PrismaModule } from './prisma/prisma.module'

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
    }),
    PrismaModule,
    OutboxModule,
  ],
})
export class WorkerModule {}
