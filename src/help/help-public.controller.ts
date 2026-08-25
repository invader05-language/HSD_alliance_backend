import { Controller, Get, Param, UseGuards } from '@nestjs/common'
import { ApiNotFoundResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicHelpListResponseDto, PublicHelpResponseDto } from './dto/help-response.dto'
import { HelpService } from './help.service'
import { HelpRetiredGuard } from './help-retired.guard'

@ApiTags('Public Help') @Controller('public/help') @UseGuards(HelpRetiredGuard)
export class HelpPublicController {
  constructor(private readonly help: HelpService) {}
  @Get() @ApiOkResponse({ type: PublicHelpListResponseDto }) list() { return this.help.publicList() }
  @Get(':slug') @ApiOkResponse({ type: PublicHelpResponseDto }) @ApiNotFoundResponse({ description: 'Help article is not published' }) detail(@Param('slug') slug: string) { return this.help.publicDetail(slug) }
}
