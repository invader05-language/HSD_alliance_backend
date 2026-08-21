import { Module } from '@nestjs/common'
import { HomepagePublicController } from './homepage-public.controller'
import { HomepageService } from './homepage.service'

@Module({ controllers: [HomepagePublicController], providers: [HomepageService] })
export class HomepageModule {}
