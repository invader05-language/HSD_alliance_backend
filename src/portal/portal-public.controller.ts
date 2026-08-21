import { Controller, Get } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { PublicPortalResponseDto } from './dto/portal-response.dto'
import { PortalService } from './portal.service'

@ApiTags('Public portal')
@Controller('public/portal')
export class PortalPublicController {
  constructor(private readonly portal: PortalService) {}

  @Get()
  @ApiOperation({ summary: 'Resolve the latest published portal configuration with read-time fallbacks' })
  @ApiOkResponse({ type: PublicPortalResponseDto })
  read() {
    return this.portal.publicPortal()
  }
}
