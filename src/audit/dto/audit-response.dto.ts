import { ApiProperty } from '@nestjs/swagger'
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface'

export type JsonScalar = string | number | boolean | null
export type SafeAuditSnapshot = Record<string, JsonScalar | JsonScalar[]>

export const jsonScalarOrArrayOpenApiSchema = {
  oneOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { nullable: true, enum: [null] },
    {
      type: 'array',
      items: {
        oneOf: [
          { type: 'string' },
          { type: 'number' },
          { type: 'boolean' },
          { nullable: true, enum: [null] },
        ],
      },
    },
  ],
} satisfies SchemaObject

export class SafeAuditActorDto {
  @ApiProperty({ enum: ['account', 'system'] })
  type!: 'account' | 'system'

  @ApiProperty({ type: 'string', format: 'uuid', nullable: true })
  accountId!: string | null

  @ApiProperty({ type: 'string', nullable: true })
  username!: string | null

  @ApiProperty()
  displayName!: string
}

export class SafeAuditTargetDto {
  @ApiProperty()
  type!: string

  @ApiProperty()
  id!: string
}

export class SafeAuditEventDto {
  @ApiProperty({ format: 'uuid' })
  id!: string

  @ApiProperty({ type: SafeAuditActorDto })
  actor!: SafeAuditActorDto

  @ApiProperty()
  action!: string

  @ApiProperty({ type: SafeAuditTargetDto })
  target!: SafeAuditTargetDto

  @ApiProperty({ type: 'object', nullable: true, additionalProperties: jsonScalarOrArrayOpenApiSchema })
  before!: SafeAuditSnapshot | null

  @ApiProperty({ type: 'object', nullable: true, additionalProperties: jsonScalarOrArrayOpenApiSchema })
  after!: SafeAuditSnapshot | null

  @ApiProperty({ type: 'string', nullable: true })
  reason!: string | null

  @ApiProperty({ type: 'string', format: 'date-time' })
  createdAt!: string
}

export class SafeAuditEventListDto {
  @ApiProperty({ minimum: 1 })
  page!: number

  @ApiProperty({ minimum: 1, maximum: 100 })
  pageSize!: number

  @ApiProperty({ minimum: 0 })
  total!: number

  @ApiProperty({ type: [SafeAuditEventDto] })
  items!: SafeAuditEventDto[]
}
