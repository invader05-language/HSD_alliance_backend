import { Controller, Get, Param } from '@nestjs/common'
import { ProjectsService } from './projects.service'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicProjectListResponseDto, PublicProjectResponseDto } from './dto/project-response.dto'

@ApiTags('Projects') @Controller('public/projects')
export class ProjectsPublicController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() @ApiOkResponse({ type: PublicProjectListResponseDto }) list() { return this.projects.publicList() }
  @Get(':slug') @ApiOkResponse({ type: PublicProjectResponseDto }) detail(@Param('slug') slug: string) { return this.projects.publicDetail(slug) }
}
