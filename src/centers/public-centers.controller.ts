import { Controller, Get, Param } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CentersService } from './centers.service'

@ApiTags('Public directory')
@Controller('public/centers')
export class PublicCentersController {
  constructor(private readonly centers: CentersService) {}

  @Get()
  @ApiOperation({ summary: 'List active centers with public member counts' })
  list() {
    return this.centers.listPublicCenters()
  }

  @Get(':publicSlug')
  @ApiOperation({ summary: 'Read an active center and its consented public roster' })
  detail(@Param('publicSlug') publicSlug: string) {
    return this.centers.getPublicCenter(publicSlug)
  }
}
