import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { PublicCsrfExempt } from '../auth/decorators/current-account'
import { CreatePasswordRecoveryRequestDto } from './dto/create-password-recovery-request.dto'
import { PasswordRecoveryAcceptedResponseDto } from './dto/password-recovery-response.dto'
import { PasswordRecoveryService } from './password-recovery.service'

@ApiTags('Password recovery')
@Controller('auth/password-recovery-requests')
export class PasswordRecoveryPublicController {
  constructor(private readonly service: PasswordRecoveryService) {}

  @Post()
  @HttpCode(202)
  @PublicCsrfExempt()
  @ApiOperation({ summary: 'Submit a password recovery request' })
  @ApiResponse({ status: 202, type: PasswordRecoveryAcceptedResponseDto })
  async create(@Body() input: CreatePasswordRecoveryRequestDto, @Req() request: FastifyRequest): Promise<PasswordRecoveryAcceptedResponseDto> {
    return this.service.submitPublic(input.account, { now: new Date(), ipAddress: request.ip })
  }
}
