import { Controller, Get, Param } from '@nestjs/common'
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { ContentService } from './content.service'
import { PublicContentListResponseDto, PublicContentResponseDto } from './dto/content-response.dto'

@ApiTags('Public content')
@Controller('public/content')
export class ContentPublicController {
  constructor(private readonly content: ContentService) {}

  @Get()
  @ApiOperation({ summary: 'List live selected published revisions for all content kinds' })
  @ApiOkResponse({ description: 'De-sensitized live published content list', type: PublicContentListResponseDto })
  list() {
    return this.content.publicList()
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Read the selected published revision for a flash, article, or notice' })
  @ApiOkResponse({ description: 'De-sensitized published content detail', type: PublicContentResponseDto })
  @ApiNotFoundResponse({ description: 'Content is not public' })
  detail(@Param('slug') slug: string) {
    return this.content.publicDetail(slug)
  }
}
