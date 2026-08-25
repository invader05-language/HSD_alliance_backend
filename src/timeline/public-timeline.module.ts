import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { PublicTimelineController } from './public-timeline.controller'
import { PublicTimelineService } from './public-timeline.service'

@Module({ imports: [PrismaModule], controllers: [PublicTimelineController], providers: [PublicTimelineService] })
export class PublicTimelineModule {}
