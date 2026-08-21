import { Controller, Get, Param } from '@nestjs/common'
import { ActivitiesService } from './activities.service'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicActivityListResponseDto, PublicActivityResponseDto } from './dto/activity-response.dto'
@ApiTags('Activities') @Controller('public/activities')
export class ActivitiesPublicController { constructor(private readonly activities: ActivitiesService) {} @Get() @ApiOkResponse({ type: PublicActivityListResponseDto }) list() { return this.activities.publicList() } @Get(':slug') @ApiOkResponse({ type: PublicActivityResponseDto }) detail(@Param('slug') slug: string) { return this.activities.publicDetail(slug) } }
