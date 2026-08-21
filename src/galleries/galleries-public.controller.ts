import { Controller, Get, Param } from '@nestjs/common'
import { ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { PublicGalleryListResponseDto, PublicGalleryResponseDto } from './dto/gallery-response.dto'
import { GalleriesService } from './galleries.service'
@ApiTags('Galleries') @Controller('public/galleries') export class GalleriesPublicController { constructor(private readonly galleries: GalleriesService) {} @Get() @ApiOkResponse({ type: PublicGalleryListResponseDto }) list() { return this.galleries.publicList() } @Get(':slug') @ApiOkResponse({ type: PublicGalleryResponseDto }) detail(@Param('slug') slug: string) { return this.galleries.publicDetail(slug) } }
