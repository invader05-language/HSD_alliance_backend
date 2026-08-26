import { ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator'

export const memberActivityRegistrationStatuses = ['registered', 'accepted', 'rejected', 'cancelled'] as const
export type MemberActivityRegistrationStatus = typeof memberActivityRegistrationStatuses[number]

export class ListMemberActivityRegistrationsDto {
  @ApiPropertyOptional({ type: 'integer', default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1

  @ApiPropertyOptional({ type: 'integer', default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20

  @ApiPropertyOptional({ enum: memberActivityRegistrationStatuses })
  @IsOptional()
  @IsIn(memberActivityRegistrationStatuses)
  status?: MemberActivityRegistrationStatus
}
