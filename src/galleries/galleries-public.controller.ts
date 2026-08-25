import { Controller, Get, Param, Query } from '@nestjs/common'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicGalleryListResponseDto, PublicGalleryResponseDto } from './dto/gallery-response.dto'
import { GalleriesService } from './galleries.service'
import { ListPublicGalleryDto } from '../common/dto/list-public.dto'
@ApiTags('Galleries') @Controller('public/galleries') export class GalleriesPublicController { constructor(private readonly galleries: GalleriesService) {} @Get() @ApiOkResponse({ type: PublicGalleryListResponseDto }) list(@Query() query: ListPublicGalleryDto) { return this.galleries.publicList(query) } @Get(':slug') @ApiOkResponse({ type: PublicGalleryResponseDto }) detail(@Param('slug') slug: string) { return this.galleries.publicDetail(slug) } }
