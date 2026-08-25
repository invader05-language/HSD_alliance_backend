import { Controller, Get, Query } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { PublicTimelineService } from './public-timeline.service'
import { ListPublicTimelineDto, PublicTimelineListResponseDto } from './dto/public-timeline.dto'

@ApiTags('Public timeline')
@Controller('public/timeline')
export class PublicTimelineController {
  constructor(private readonly timeline: PublicTimelineService) {}

  @Get()
  @ApiOperation({ summary: 'List the public activity, news, and notice timeline' })
  @ApiOkResponse({ type: PublicTimelineListResponseDto })
  list(@Query() query: ListPublicTimelineDto) {
    return this.timeline.list(query)
  }
}
