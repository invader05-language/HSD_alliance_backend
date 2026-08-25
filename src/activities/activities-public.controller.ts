import { Controller, Get, Param, Query } from '@nestjs/common'
import { ActivitiesService } from './activities.service'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicActivityListResponseDto, PublicActivityResponseDto } from './dto/activity-response.dto'
import { ListPublicDto } from '../common/dto/list-public.dto'
@ApiTags('Activities') @Controller('public/activities')
export class ActivitiesPublicController { constructor(private readonly activities: ActivitiesService) {} @Get() @ApiOkResponse({ type: PublicActivityListResponseDto }) list(@Query() query: ListPublicDto) { return this.activities.publicList(query) } @Get(':slug') @ApiOkResponse({ type: PublicActivityResponseDto }) detail(@Param('slug') slug: string) { return this.activities.publicDetail(slug) } }
