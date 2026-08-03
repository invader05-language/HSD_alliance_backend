import { Controller, Get } from '@nestjs/common'
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { HealthService } from './health.service'

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  @ApiOperation({ summary: 'Check whether the API process is alive' })
  @ApiOkResponse({
    schema: {
      example: { status: 'ok', service: 'hsd-api' },
    },
  })
  liveness(): { status: 'ok'; service: 'hsd-api' } {
    return this.healthService.liveness()
  }

  @Get('ready')
  @ApiOperation({ summary: 'Check whether the API can reach its database' })
  @ApiOkResponse({
    schema: {
      example: { status: 'ready', database: 'up' },
    },
  })
  readiness(): Promise<{ status: 'ready'; database: 'up' }> {
    return this.healthService.readiness()
  }
}
