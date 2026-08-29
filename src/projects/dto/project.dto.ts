import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export const PROJECT_CATEGORY_VALUES = ['CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION'] as const
export type ProjectCategory = typeof PROJECT_CATEGORY_VALUES[number]

export class CreateProjectDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty({ format: 'uuid' }) @IsUUID() centerId!: string
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: '项目地址只能使用小写英文、数字和连字符' }) @MaxLength(120, { message: '项目地址不能超过120个字符' }) slug!: string
  @ApiProperty() @IsString() @MaxLength(200, { message: '标题不能超过200个字符' }) title!: string
  @ApiProperty() @IsString() @MaxLength(20, { message: '年份不能超过20个字符' }) year!: string
  @ApiProperty() @IsString() @MaxLength(3000, { message: '项目简介不能超过3000个字符' }) description!: string
  @ApiProperty() @IsString() @MaxLength(1000, { message: '当前成果不能超过1000个字符' }) achievement!: string
  @ApiProperty() @IsString() @MaxLength(200, { message: '项目阶段不能超过200个字符' }) projectStage!: string
  @ApiProperty() @IsString() @MaxLength(2000, { message: '问题描述不能超过2000个字符' }) challenge!: string
  @ApiProperty() @IsString() @MaxLength(2000, { message: '解决方案不能超过2000个字符' }) solution!: string
  @ApiProperty({ enum: PROJECT_CATEGORY_VALUES }) @IsEnum(PROJECT_CATEGORY_VALUES) category!: ProjectCategory
  @ApiPropertyOptional({ type: Number, minimum: 1, nullable: true }) @IsOptional() @IsInt({ message: '展示排序必须是整数' }) @Min(1, { message: '展示排序必须为1以上的整数' }) displayOrder?: number | null
  @ApiPropertyOptional({ type: [String], format: 'uuid' }) @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) memberPersonIds?: string[]
  @ApiPropertyOptional({ type: [String], description: 'Project member names in display order' }) @IsOptional() @IsArray() @ArrayMinSize(1, { message: '至少填写一名项目成员' }) @ArrayMaxSize(100, { message: '项目成员不能超过100人' }) @IsString({ each: true }) @MaxLength(120, { each: true, message: '项目成员姓名不能超过120个字符' }) memberNames?: string[]
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() coverAttachmentId?: string
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID(undefined, { each: true }) detailAttachmentIds?: string[]
}

export class UpdateProjectDto extends PartialType(OmitType(CreateProjectDto, ['expectedVersion'] as const)) {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) declare expectedVersion: number
}

export class ProjectCommandDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

export class ProjectOfflineDto extends ProjectCommandDto {
  @ApiProperty() @IsString() @MaxLength(500) reason!: string
}
