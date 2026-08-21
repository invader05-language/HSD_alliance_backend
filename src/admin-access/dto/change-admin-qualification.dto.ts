import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator'

export class ChangeAdminQualificationDto {
  @ApiPropertyOptional({ description: 'Explicit confirmation for consequential actions' })
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean

  @ApiProperty({ minimum: 1, description: 'Required optimistic-lock account version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number
}

export class GrantAdminQualificationDto extends ChangeAdminQualificationDto {
  @ApiProperty({ format: 'uuid', description: 'Center this administrator can manage' })
  @IsUUID()
  adminCenterId!: string
}

export class OwnerRoleQualificationDto {
  @ApiPropertyOptional({ description: 'Explicit confirmation for consequential actions' })
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean

  @ApiProperty({ minimum: 1, description: 'Required optimistic-lock account version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number
}

export class DemoteOwnerDto extends OwnerRoleQualificationDto {
  @ApiProperty({ format: 'uuid', description: 'Center scope assigned to the demoted owner' })
  @IsUUID()
  adminCenterId!: string
}

export class ChangeCenterLeadershipDto {
  @ApiPropertyOptional({ description: 'Explicit confirmation for consequential actions' })
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean

  @ApiProperty({ minimum: 1, description: 'Optimistic-lock target account version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedAccountVersion!: number
}

export class ListAdminAccountsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string

  @ApiPropertyOptional({ enum: ['ENABLED', 'DISABLED'] })
  @IsOptional()
  @IsIn(['ENABLED', 'DISABLED'])
  status?: 'ENABLED' | 'DISABLED'

  @ApiPropertyOptional({ enum: ['MEMBER', 'ADMIN', 'OWNER'] })
  @IsOptional()
  @IsIn(['MEMBER', 'ADMIN', 'OWNER'])
  adminLevel?: 'MEMBER' | 'ADMIN' | 'OWNER'

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  centerId?: string

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20
}
