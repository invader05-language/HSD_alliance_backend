import { ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator'

export class ListActivityRegistrationsDto {
  @ApiPropertyOptional({ format: 'uuid', description: '按活动筛选；省略时查询当前管理员可见的全部活动' }) @IsOptional() @IsUUID() activityId?: string
  @ApiPropertyOptional({ description: '姓名或学号' }) @IsOptional() @IsString() search?: string
  @ApiPropertyOptional({ enum: ['registered', 'accepted', 'rejected', 'cancelled'] }) @IsOptional() @IsIn(['registered', 'accepted', 'rejected', 'cancelled']) status?: string
  @ApiPropertyOptional({ default: 1, minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1
  @ApiPropertyOptional({ default: 100, minimum: 1, maximum: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) pageSize = 100
}
