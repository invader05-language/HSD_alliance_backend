import { ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator'
import { GALLERY_CATEGORY_CODES } from '../../galleries/dto/gallery.dto'

/** Optional query pagination. Omitting both values preserves the legacy list shape. */
export class ListPublicDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, description: 'Page number; provide with pageSize for paginated output.' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize?: number
}

export class ListPublicGalleryDto extends ListPublicDto {
  @ApiPropertyOptional({ enum: GALLERY_CATEGORY_CODES })
  @IsOptional() @IsIn(GALLERY_CATEGORY_CODES)
  category?: typeof GALLERY_CATEGORY_CODES[number]
}
