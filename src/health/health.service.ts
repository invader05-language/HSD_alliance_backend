import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'

@Injectable()
export class HealthService {
  constructor(private readonly prisma: PrismaService) {}

  liveness(): { status: 'ok'; service: 'hsd-api' } {
    return {
      status: 'ok',
      service: 'hsd-api',
    }
  }

  async readiness(): Promise<{ status: 'ready'; database: 'up' }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`
    } catch {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        database: 'down',
      })
    }

    return {
      status: 'ready',
      database: 'up',
    }
  }
}
