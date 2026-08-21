import { ApiProperty, PartialType, PickType } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsString, Matches, MaxLength, Min, MinLength } from 'class-validator'

export class CreateHelpDto {
  @ApiProperty({ example: 'account-login' }) @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(80) slug!: string
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) title!: string
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(300) summary!: string
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(20000) body!: string
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) expectedVersion!: number
}

export class UpdateHelpDraftDto extends PartialType(PickType(CreateHelpDto, ['title', 'summary', 'body'] as const)) {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

export class PublishHelpDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiProperty() @IsBoolean() confirmed!: boolean
}
