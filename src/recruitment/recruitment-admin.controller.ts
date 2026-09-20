import { Type } from 'class-transformer'
import { IsInt, Max, Min } from 'class-validator'
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  applyDecorators,
} from '@nestjs/common'
import {
  ApiCookieAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin, RequireOwner } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import {
  AdminRecruitmentApplicationDto,
  AdminRecruitmentApplicationListDto,
  AdminRecruitmentBatchDto,
  AdminRecruitmentBatchListDto,
  RecruitmentBatchLifecycleEventListDto,
} from '../common/openapi/recruitment-response.dto'
import { CreateRecruitmentBatchDto } from './dto/create-recruitment-batch.dto'
import { ListRecruitmentApplicationsDto } from './dto/list-recruitment-applications.dto'
import { ListRecruitmentLifecycleEventsDto } from './dto/list-recruitment-lifecycle-events.dto'
import { RecruitmentBatchCommandDto, type BatchLifecycleCommand } from './dto/recruitment-batch-command.dto'
import { UpdateRecruitmentBatchDto } from './dto/update-recruitment-batch.dto'
import { ReconcileInterviewSlotsDto } from './dto/interview-slot.dto'
import { RecruitmentService } from './recruitment.service'

class ListRecruitmentBatchesDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20
}

const csrfHeader = {
  name: 'X-CSRF-Token',
  description: 'CSRF token returned by login or password-change responses',
  required: true,
} as const

const OwnerBatchMutation = () => applyDecorators(
  RequireOwner(),
  UseGuards(SessionGuard, OwnerGuard),
  ApiHeader(csrfHeader),
)

const OwnerBatchCommand = () => applyDecorators(
  OwnerBatchMutation(),
  ApiOperation({ summary: 'Execute a versioned recruitment batch lifecycle command' }),
  ApiOkResponse({ type: AdminRecruitmentBatchDto }),
)

const AdminBatchRead = () => applyDecorators(
  RequireAdmin(),
  UseGuards(SessionGuard, AdminGuard),
)

@ApiTags('Recruitment administration')
@ApiCookieAuth('sessionCookie')
@Controller('admin/recruitment/batches')
export class RecruitmentAdminController {
  constructor(private readonly recruitment: RecruitmentService) {}

  @Post()
  @OwnerBatchMutation()
  @ApiOperation({ summary: 'Create a draft recruitment batch' })
  @ApiCreatedResponse({ type: AdminRecruitmentBatchDto })
  create(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Body() input: CreateRecruitmentBatchDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.createBatch(
      { id: actor.id, requestId: request.requestId },
      input,
    )
  }

  @Get()
  @AdminBatchRead()
  @ApiOperation({ summary: 'List recruitment batch metadata within administrator scope' })
  @ApiOkResponse({ type: AdminRecruitmentBatchListDto })
  list(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Query() query: ListRecruitmentBatchesDto,
  ) {
    return this.recruitment.listBatches(actor.id, query)
  }

  @Get(':batchId')
  @AdminBatchRead()
  @ApiOperation({ summary: 'Read recruitment batch metadata within administrator scope' })
  @ApiOkResponse({ type: AdminRecruitmentBatchDto })
  detail(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.recruitment.getBatch(actor.id, batchId)
  }

  @Get(':batchId/lifecycle-events')
  @AdminBatchRead()
  @ApiOperation({ summary: 'List the canonical lifecycle history for a recruitment batch' })
  @ApiOkResponse({ type: RecruitmentBatchLifecycleEventListDto })
  lifecycleEvents(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() query: ListRecruitmentLifecycleEventsDto,
  ) {
    return this.recruitment.listBatchLifecycleEvents(actor.id, batchId, query)
  }

  @Get(':batchId/applications')
  @AdminBatchRead()
  @ApiOperation({ summary: 'List recruitment applications within first-choice administrator scope' })
  @ApiOkResponse({ type: AdminRecruitmentApplicationListDto })
  applications(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() query: ListRecruitmentApplicationsDto,
  ) {
    return this.recruitment.listApplications(actor.id, batchId, query)
  }

  @Get(':batchId/applications/export.csv')
  @AdminBatchRead()
  @ApiOperation({ summary: 'Export the filtered first-choice recruitment roster as safe UTF-8 CSV' })
  @ApiOkResponse({
    description: 'UTF-8 BOM-prefixed recruitment roster',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  async exportApplications(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() query: ListRecruitmentApplicationsDto,
    @Res() reply: FastifyReply,
  ) {
    const { batch, applications } = await this.recruitment.listApplicationsForCsv(actor.id, batchId, query)
    const headers = ['姓名', '学号', '联系方式', '第一志愿', '第二志愿', '第三志愿', '白泽方向', '是否接受调剂', '面试开始（中国标准时间）', '面试结束（中国标准时间）', '面试安排状态', '提交时间']
    const rows = applications.map((application) => {
      const preference = (rank: number) => application.preferences.find((item) => item.rank === rank)?.center.name ?? ''
      return [
        application.applicantProfileSnapshot.name,
        application.applicantProfileSnapshot.studentId,
        application.contact,
        preference(1),
        preference(2),
        preference(3),
        application.baizeDirection ?? '',
        application.acceptsAdjustment ? '接受' : '不接受',
        formatShanghaiTimestamp(application.interviewSelection?.startAt),
        formatShanghaiTimestamp(application.interviewSelection?.endAt),
        interviewSelectionStatusLabel(application.interviewSelection?.status),
        application.submittedAt,
      ]
    })
    const csv = '\uFEFF' + [headers, ...rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n')
    const timestamp = formatShanghaiFileTimestamp(new Date())
    const safeBatchName = batch.name
      .normalize('NFKC')
      .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48) || 'recruitment'
    const filename = `HSD-${safeBatchName}-报名名单-${timestamp}.csv`
    const asciiBatchName = safeBatchName.replace(/[^\x20-\x7E]/g, '-').replace(/-+/g, '-').slice(0, 48)
      || 'recruitment'
    const asciiFilename = `HSD-${asciiBatchName}-roster-${timestamp}.csv`
    reply.header('Content-Type', 'text/csv; charset=utf-8')
    reply.header(
      'Content-Disposition',
      `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeRfc5987Value(filename)}`,
    )
    return reply.send(csv)
  }

  @Get(':batchId/applications/:applicationId')
  @AdminBatchRead()
  @ApiOperation({ summary: 'Read a recruitment application within first-choice administrator scope' })
  @ApiOkResponse({ type: AdminRecruitmentApplicationDto })
  applicationDetail(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
  ) {
    return this.recruitment.getApplication(actor.id, batchId, applicationId)
  }

  @Patch(':batchId')
  @OwnerBatchMutation()
  @ApiOperation({ summary: 'Update recruitment batch configuration' })
  @ApiOkResponse({ type: AdminRecruitmentBatchDto })
  update(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: UpdateRecruitmentBatchDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.updateBatch(
      { id: actor.id, requestId: request.requestId },
      batchId,
      input,
    )
  }

  @Put(':batchId/interview-slots')
  @Patch(':batchId/interview-slots')
  @OwnerBatchMutation()
  @ApiOperation({ summary: 'Reconcile a recruitment batch interview slot schedule' })
  @ApiOkResponse({ type: AdminRecruitmentBatchDto })
  reconcileInterviewSlots(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: ReconcileInterviewSlotsDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.reconcileInterviewSlots({ id: actor.id, requestId: request.requestId }, batchId, input)
  }

  @Post(':batchId/publish')
  @HttpCode(200)
  @OwnerBatchCommand()
  publish(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'publish', input)
  }

  @Post(':batchId/open-now')
  @HttpCode(200)
  @OwnerBatchCommand()
  openNow(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'open-now', input)
  }

  @Post(':batchId/pause')
  @HttpCode(200)
  @OwnerBatchCommand()
  pause(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'pause', input)
  }

  @Post(':batchId/resume')
  @HttpCode(200)
  @OwnerBatchCommand()
  resume(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'resume', input)
  }

  @Post(':batchId/close')
  @HttpCode(200)
  @OwnerBatchCommand()
  close(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'close', input)
  }

  @Post(':batchId/reopen')
  @HttpCode(200)
  @OwnerBatchCommand()
  reopen(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'reopen', input)
  }

  @Post(':batchId/archive')
  @HttpCode(200)
  @OwnerBatchCommand()
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['expectedVersion', 'confirmed'],
      properties: {
        expectedVersion: { type: 'integer', minimum: 1 },
        confirmed: { type: 'boolean', enum: [true] },
        reason: { type: 'string', minLength: 1, maxLength: 500 },
      },
    },
  })
  archive(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: RecruitmentBatchCommandDto,
    @Req() request: FastifyRequest,
  ) {
    return this.execute(actor, request, batchId, 'archive', input)
  }

  private execute(
    actor: AuthenticatedAccount,
    request: FastifyRequest,
    batchId: string,
    command: BatchLifecycleCommand,
    input: RecruitmentBatchCommandDto,
  ) {
    return this.recruitment.executeBatchCommand(
      { id: actor.id, requestId: request.requestId },
      batchId,
      command,
      input,
    )
  }
}

const neutralizeFormula = (value: unknown): string => {
  const text = String(value ?? '')
  return /^[=+\-@]/.test(text) ? `'${text}` : text
}

const csvCell = (value: unknown): string => `"${neutralizeFormula(value).replaceAll('"', '""')}"`

const encodeRfc5987Value = (value: string): string => encodeURIComponent(value)
  .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

const interviewSelectionStatusLabel = (status: string | undefined): string => {
  if (status === 'CONFIRMED') return '已确认'
  if (status === 'RESELECTION_REQUIRED') return '待重新选择'
  if (status === 'RELEASED') return '已释放'
  return ''
}

const formatShanghaiTimestamp = (value: string | undefined): string => {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

const formatShanghaiFileTimestamp = (date: Date): string => {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, part.value]))
  return `${values.year}${values.month}${values.day}-${values.hour}${values.minute}`
}
