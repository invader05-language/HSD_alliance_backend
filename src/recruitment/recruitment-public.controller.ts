import { Controller, Get } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { PublicRecruitmentBatchEnvelopeDto } from '../common/openapi/recruitment-response.dto'
import { RecruitmentService } from './recruitment.service'

@ApiTags('Recruitment')
@Controller('recruitment')
export class RecruitmentPublicController {
  constructor(private readonly recruitment: RecruitmentService) {}

  @Get('current')
  @ApiOperation({ summary: 'Discover the single effective-open recruitment batch' })
  @ApiOkResponse({ type: PublicRecruitmentBatchEnvelopeDto })
  current() {
    return this.recruitment.getCurrentOpenBatch(new Date())
  }

  @Get('upcoming')
  @ApiOperation({ summary: 'Discover the nearest upcoming recruitment batch' })
  @ApiOkResponse({ type: PublicRecruitmentBatchEnvelopeDto })
  upcoming() {
    return this.recruitment.getUpcomingBatch(new Date())
  }
}
