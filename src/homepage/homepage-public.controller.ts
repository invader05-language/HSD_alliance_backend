import { Controller, Get } from '@nestjs/common'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicHomepageStatsResponseDto } from './dto/homepage-stats-response.dto'
import { HomepageService } from './homepage.service'

@ApiTags('Public homepage')
@Controller('public/homepage')
export class HomepagePublicController {
  constructor(private readonly homepage: HomepageService) {}

  @Get('stats')
  @ApiOkResponse({ type: PublicHomepageStatsResponseDto })
  stats() {
    return this.homepage.publicStats()
  }
}
