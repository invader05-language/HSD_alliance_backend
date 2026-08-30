import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { DecideRegistrationDto } from './dto/registration.dto'
import { RegistrationsService } from './registrations.service'
import { RegistrationListResponseDto, RegistrationResponseDto } from './dto/registration-response.dto'
import { PublishRegistrationTemplateDto, SaveRegistrationTemplateDto } from './dto/registration-template.dto'
import { ActivityRegistrationFormResponseDto, RegistrationTemplateResponseDto } from './dto/registration-template-response.dto'
import { RegistrationTemplateService } from './registration-template.service'
import { ListActivityRegistrationsDto } from './dto/list-activity-registrations.dto'

@ApiTags('Activity registrations') @ApiCookieAuth('sessionCookie') @Controller('admin') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class RegistrationsAdminController {
  constructor(private readonly registrations: RegistrationsService, private readonly templates: RegistrationTemplateService) {}
  @Get('registration-template') @ApiOkResponse({ type: RegistrationTemplateResponseDto }) template() { return this.templates.getTemplate() }
  @Post('registration-template/draft') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RegistrationTemplateResponseDto }) saveTemplate(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: SaveRegistrationTemplateDto, @Req() req: FastifyRequest) { return this.templates.saveDraft({ id: actor.id, requestId: req.requestId }, input) }
  @Post('registration-template/publish') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RegistrationTemplateResponseDto }) publishTemplate(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: PublishRegistrationTemplateDto, @Req() req: FastifyRequest) { return this.templates.publish({ id: actor.id, requestId: req.requestId }, input) }
  @Get('activities/:activityId/registration-form') @ApiOkResponse({ type: ActivityRegistrationFormResponseDto }) form(@CurrentAccount() actor: AuthenticatedAccount, @Param('activityId', ParseUUIDPipe) activityId: string) { return this.templates.getFormForActivityId(actor.id, activityId) }
  @Get('activities/:activityId/registrations/export.csv') @ApiOkResponse({ description: 'UTF-8 BOM-prefixed activity registration roster', content: { 'text/csv': { schema: { type: 'string' } } } }) async export(@CurrentAccount() actor: AuthenticatedAccount, @Param('activityId', ParseUUIDPipe) activityId: string, @Query() query: ListActivityRegistrationsDto, @Req() req: FastifyRequest, @Res() reply: FastifyReply) { const data = await this.registrations.exportForAdmin(actor.id, activityId, query, req.requestId); const fieldHeaders = data.fields.map((field) => field.label); const headers = ['姓名', '学号', '报名状态', '报名时间', ...fieldHeaders]; const rows = data.items.map((item) => [item.name, item.studentId, item.status, item.registeredAt, ...data.fields.map((field) => (item.answers as Record<string, unknown>)[field.id] instanceof Array ? ((item.answers as Record<string, unknown>)[field.id] as unknown[]).join('、') : (item.answers as Record<string, unknown>)[field.id] ?? '')]); const csv = '\uFEFF' + [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n'); const filename = `HSD-${safeFilename(data.title)}-activity-roster-${formatTimestamp(new Date())}.csv`; reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${filename}"`); return reply.send(csv) }
  @Get('activities/:activityId/registrations') @ApiOkResponse({ type: RegistrationListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount, @Param('activityId', ParseUUIDPipe) activityId: string, @Query() query: ListActivityRegistrationsDto) { return this.registrations.listForAdmin(actor.id, activityId, query) }
  @Get('registrations') @ApiOkResponse({ type: RegistrationListResponseDto }) listAll(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListActivityRegistrationsDto) { return this.registrations.listAllForAdmin(actor.id, query) }
  @Get('registrations/:id') @ApiOkResponse({ type: RegistrationResponseDto }) detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.registrations.detailForAdmin(actor.id, id) }
  @Post('registrations/:id/decision') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RegistrationResponseDto }) decide(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: DecideRegistrationDto, @Req() req: FastifyRequest) { return this.registrations.decide({ id: actor.id, requestId: req.requestId }, id, input) }
}

const csvCell = (value: unknown): string => {
  const text = String(value ?? '')
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}
const safeFilename = (value: string): string => value.normalize('NFKC').replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 48) || 'activity'
const formatTimestamp = (date: Date): string => { const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value])); return `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}` }
