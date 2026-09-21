import { BaizeDirection } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

export class HealthLiveResponseDto {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok'
  @ApiProperty({ enum: ['hsd-api'] }) service!: 'hsd-api'
}

export class HealthReadyResponseDto {
  @ApiProperty({ enum: ['ready'] }) status!: 'ready'
  @ApiProperty({ enum: ['up'] }) database!: 'up'
}

export class AuthSessionResponseDto {
  @ApiProperty() mustChangePassword!: boolean
  @ApiProperty({ description: 'Send as X-CSRF-Token on authenticated state-changing requests' }) csrfToken!: string
  @ApiProperty({ format: 'date-time' }) expiresAt!: string
}

export class SessionAdminCenterSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['CENTER_MINISTER'] }) role!: 'CENTER_MINISTER'
}

export class SessionAccountResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ enum: ['MEMBER', 'ADMIN', 'OWNER'] }) adminLevel!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) adminCenterId!: string | null
  @ApiPropertyOptional({ type: () => SessionAdminCenterSummaryResponseDto, nullable: true }) adminCenter?: SessionAdminCenterSummaryResponseDto | null
  @ApiProperty({ type: [String] }) capabilities!: string[]
}

export class SessionPersonResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiPropertyOptional() studentId?: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['PREPARATORY', 'FORMAL_MEMBER', 'NOT_ADMITTED'] }) status!: string
}

export class CurrentSessionResponseDto {
  @ApiProperty({ type: () => SessionAccountResponseDto }) account!: SessionAccountResponseDto
  @ApiProperty({ type: () => SessionPersonResponseDto }) person!: SessionPersonResponseDto
  @ApiProperty() mustChangePassword!: boolean
}

export class AvatarResponseDto {
  @ApiProperty({ enum: ['default', 'asset'] }) kind!: 'default' | 'asset'
  @ApiPropertyOptional({ description: 'Opaque public media capability token; never a database asset ID' }) publicToken?: string
  @ApiPropertyOptional({ enum: ['white-hsd'] }) variant?: 'white-hsd'
}

export class CenterSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
}

export class MembershipResponseDto {
  @ApiProperty({ enum: ['REGULAR', 'CORE'] }) duty!: string
  @ApiProperty({ minimum: 1, description: 'Optimistic-lock membership version' }) version!: number
  @ApiProperty({ type: () => CenterSummaryResponseDto }) center!: CenterSummaryResponseDto
}

export class MemberProfileResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty() studentId!: string
  @ApiProperty() grade!: string
  @ApiProperty() className!: string
  @ApiProperty({ type: String, nullable: true }) contact!: string | null
  @ApiProperty({ type: String, nullable: true }) bio!: string | null
  @ApiProperty({ type: String, nullable: true }) biography!: string | null
  @ApiProperty({ enum: ['PREPARATORY', 'FORMAL_MEMBER', 'NOT_ADMITTED'] }) status!: string
  @ApiProperty({ type: String, enum: BaizeDirection, nullable: true }) baizeDirection!: BaizeDirection | null
  @ApiProperty({ type: () => AvatarResponseDto }) avatar!: AvatarResponseDto
  @ApiProperty() publicProfileEnabled!: boolean
  @ApiProperty() version!: number
  @ApiProperty({ type: () => MembershipResponseDto, nullable: true }) membership!: MembershipResponseDto | null
}

export class PublicCoreRoleResponseDto {
  @ApiProperty() title!: string
  @ApiProperty({ minimum: 0 }) order!: number
}

export class PublicCenterIdentityResponseDto {
  @ApiProperty({ description: 'Stable public center slug' }) publicSlug!: string
  @ApiProperty() name!: string
}

export class PublicHonorResponseDto {
  @ApiProperty({ description: 'Opaque non-UUID public honor identifier' }) id!: string
  @ApiProperty() title!: string
  @ApiProperty() type!: string
  @ApiProperty() description!: string
  @ApiProperty({ format: 'date' }) awardedAt!: string
  @ApiProperty({ enum: ['day', 'month', 'year', 'unknown'] }) awardedDatePrecision!: string
  @ApiProperty() awardedDateLabel!: string
  @ApiProperty({ default: false }) featured!: boolean
}

export class PublicMemberResponseDto {
  @ApiProperty({ description: 'Stable high-entropy opaque public token for browser routes', example: '9f4a8c63d1e24b77a05f18c4e9127b3d' }) publicId!: string
  @ApiProperty() name!: string
  @ApiProperty() grade!: string
  @ApiProperty() className!: string
  @ApiProperty({ type: () => AvatarResponseDto }) avatar!: AvatarResponseDto
  @ApiProperty({ type: () => PublicCenterIdentityResponseDto }) center!: PublicCenterIdentityResponseDto
  @ApiProperty({ enum: ['REGULAR', 'CORE'] }) duty!: string
  @ApiProperty({ type: () => [PublicHonorResponseDto] }) honors!: PublicHonorResponseDto[]
  @ApiProperty({ type: () => [PublicOrganizationPositionResponseDto] }) positions!: PublicOrganizationPositionResponseDto[]
  @ApiPropertyOptional() bio?: string
  @ApiPropertyOptional() biography?: string
  @ApiPropertyOptional({ type: String, enum: BaizeDirection }) baizeDirection?: BaizeDirection
  @ApiPropertyOptional({ type: () => PublicCoreRoleResponseDto }) coreRole?: PublicCoreRoleResponseDto
}

export class PublicOrganizationPositionResponseDto {
  @ApiProperty({ enum: ['ALLIANCE_OWNER', 'CENTER_MINISTER', 'PROJECT_LEAD'] }) type!: string
  @ApiPropertyOptional() centerPublicSlug?: string
}

export class PublicMemberListResponseDto {
  @ApiProperty({ type: () => [PublicMemberResponseDto] }) items!: PublicMemberResponseDto[]
}

export class PublicCenterSummaryResponseDto {
  @ApiProperty({ description: 'Stable public center slug' }) publicSlug!: string
  @ApiProperty() name!: string
  @ApiProperty({ minimum: 0 }) publicMemberCount!: number
  @ApiProperty({ minimum: 0 }) publicCoreMemberCount!: number
}

export class PublicCenterDetailResponseDto extends PublicCenterSummaryResponseDto {
  @ApiProperty({ type: () => [PublicMemberResponseDto] }) ministers!: PublicMemberResponseDto[]
  @ApiProperty({ type: () => [PublicMemberResponseDto] }) members!: PublicMemberResponseDto[]
  @ApiProperty({ type: () => [PublicMemberResponseDto] }) coreMembers!: PublicMemberResponseDto[]
}

export class PublicCenterListResponseDto {
  @ApiProperty({ type: () => [PublicMemberResponseDto] }) allianceOwners!: PublicMemberResponseDto[]
  @ApiProperty({ type: () => [PublicCenterSummaryResponseDto] }) items!: PublicCenterSummaryResponseDto[]
}

export class OrganizationMembershipResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty({ enum: ['REGULAR', 'CORE'] }) duty!: string
  @ApiProperty({ enum: ['DIRECT_ENTRY', 'RECRUITMENT', 'ADJUSTMENT'] }) source!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ format: 'date-time' }) joinedAt!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) endedAt!: string | null
  @ApiProperty({ type: () => CenterSummaryResponseDto }) center!: CenterSummaryResponseDto
}

export class RetiredOrganizationMembershipResponseDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ type: Boolean, example: true }) retired!: true
  @ApiProperty({ type: () => OrganizationMembershipResponseDto }) membership!: OrganizationMembershipResponseDto
}

export class CoreMemberRecordResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty() roleTitle!: string
  @ApiProperty({ minimum: 0 }) sortOrder!: number
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) retiredAt!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
}

export class CoreMemberListItemResponseDto extends CoreMemberRecordResponseDto {
  @ApiProperty() name!: string
  @ApiProperty({ type: () => CenterSummaryResponseDto, nullable: true }) center!: CenterSummaryResponseDto | null
}

export class CoreMemberListResponseDto {
  @ApiProperty({ type: () => [CoreMemberListItemResponseDto] }) items!: CoreMemberListItemResponseDto[]
}

export class RetiredCoreMemberResponseDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ type: Boolean, example: true }) retired!: true
  @ApiProperty({ type: () => CoreMemberRecordResponseDto }) coreMember!: CoreMemberRecordResponseDto
}

export class PreparatoryMemberImportRowResponseDto {
  @ApiProperty({ minimum: 2 }) rowNumber!: number
  @ApiProperty() studentId!: string
  @ApiProperty({ enum: ['ready', 'created', 'duplicate', 'invalid', 'failed'] }) status!: string
  @ApiPropertyOptional() code?: string
  @ApiPropertyOptional() message?: string
}

export class PreparatoryMemberImportReportResponseDto {
  @ApiProperty({ enum: ['dry-run', 'commit'] }) mode!: string
  @ApiProperty({ minimum: 0 }) totalRows!: number
  @ApiProperty({ minimum: 0 }) readyRows!: number
  @ApiProperty({ minimum: 0 }) createdRows!: number
  @ApiProperty({ minimum: 0 }) duplicateRows!: number
  @ApiProperty({ minimum: 0 }) invalidRows!: number
  @ApiProperty({ minimum: 0 }) failedRows!: number
  @ApiProperty({ type: () => [PreparatoryMemberImportRowResponseDto] }) rows!: PreparatoryMemberImportRowResponseDto[]
}

export class ManagedMemberCreatedResponseDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ format: 'uuid' }) accountId!: string
  @ApiProperty() username!: string
  @ApiProperty() mustChangePassword!: boolean
}

export class ManagedAccountSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() username!: string
  @ApiProperty({ enum: ['ENABLED', 'DISABLED'] }) status!: string
  @ApiProperty({ enum: ['MEMBER', 'ADMIN', 'OWNER'] }) adminLevel!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) adminCenterId!: string | null
  @ApiProperty() mustChangePassword!: boolean
  @ApiProperty({ minimum: 1 }) version!: number
}

export class ManagedMemberResponseDto extends MemberProfileResponseDto {
  @ApiProperty({ type: () => ManagedAccountSummaryResponseDto, nullable: true }) account!: ManagedAccountSummaryResponseDto | null
  @ApiProperty({ type: () => CoreMemberRecordResponseDto, nullable: true }) coreMember!: CoreMemberRecordResponseDto | null
  @ApiProperty({ type: () => [OrganizationPositionResponseDto] }) positions!: OrganizationPositionResponseDto[]
}

export class ManagedMemberListResponseDto {
  @ApiProperty({ type: () => [ManagedMemberResponseDto] }) items!: ManagedMemberResponseDto[]
}

export class AdminPersonSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty() studentId!: string
  @ApiProperty() grade!: string
  @ApiProperty() className!: string
}

export class OrganizationPositionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ enum: ['ALLIANCE_OWNER', 'CENTER_MINISTER', 'PROJECT_LEAD'] }) type!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) centerId!: string | null
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) projectId!: string | null
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ format: 'date-time' }) appointedAt!: string
}

export class CurrentOrganizationPermissionResponseDto {
  @ApiProperty({ format: 'uuid' }) accountId!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ enum: ['MEMBER', 'ADMIN', 'OWNER'] }) adminLevel!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) adminCenterId!: string | null
  @ApiProperty({ minimum: 1 }) version!: number
}

export class AdminCenterResponseDto extends CenterSummaryResponseDto {
  @ApiProperty() active!: boolean
  @ApiProperty({ type: () => [OrganizationPositionResponseDto] }) positions!: OrganizationPositionResponseDto[]
}

/**
 * The account qualification list only returns the center identity. The
 * positions collection belongs to the dedicated center list endpoint and is
 * intentionally not fetched by the account projection.
 */
export class AdminAccountCenterSummaryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
  @ApiProperty() active!: boolean
}

export class AdminAccountQualificationResponseDto {
  @ApiProperty({ format: 'date-time' }) appointedAt!: string
  @ApiProperty() appointedBy!: string
}

export class AdminCenterListResponseDto {
  @ApiProperty({ type: () => CurrentOrganizationPermissionResponseDto }) currentPermission!: CurrentOrganizationPermissionResponseDto
  @ApiProperty({ type: () => [AdminCenterResponseDto] }) items!: AdminCenterResponseDto[]
}

export class AdminAccountResponseDto extends ManagedAccountSummaryResponseDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastLoginAt!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
  @ApiProperty({ type: () => AdminPersonSummaryResponseDto }) person!: AdminPersonSummaryResponseDto
  @ApiProperty({ type: () => AdminAccountCenterSummaryResponseDto, nullable: true }) adminCenter!: AdminAccountCenterSummaryResponseDto | null
  @ApiProperty({ type: () => AdminAccountQualificationResponseDto, nullable: true }) qualification!: AdminAccountQualificationResponseDto | null
}

export class AdminAccountListResponseDto {
  @ApiProperty() page!: number
  @ApiProperty() pageSize!: number
  @ApiProperty() total!: number
  @ApiProperty({ type: () => [AdminAccountResponseDto] }) items!: AdminAccountResponseDto[]
}

export class CenterLeadershipResponseDto {
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
}

export class AuthorityAccountResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ enum: ['MEMBER', 'ADMIN', 'OWNER'] }) adminLevel!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) adminCenterId!: string | null
  @ApiProperty() version!: number
  @ApiProperty({ type: [String] }) capabilities!: string[]
  @ApiProperty({ type: () => CenterLeadershipResponseDto, nullable: true }) leadership!: CenterLeadershipResponseDto | null
}

export const PHASE_ONE_RESPONSE_MODELS = [
  HealthLiveResponseDto,
  HealthReadyResponseDto,
  AuthSessionResponseDto,
  SessionAdminCenterSummaryResponseDto,
  SessionAccountResponseDto,
  SessionPersonResponseDto,
  CurrentSessionResponseDto,
  AvatarResponseDto,
  CenterSummaryResponseDto,
  MembershipResponseDto,
  MemberProfileResponseDto,
  PublicMemberResponseDto,
  PublicOrganizationPositionResponseDto,
  PublicCoreRoleResponseDto,
  PublicMemberListResponseDto,
  PublicCenterSummaryResponseDto,
  PublicCenterDetailResponseDto,
  PublicCenterListResponseDto,
  OrganizationMembershipResponseDto,
  RetiredOrganizationMembershipResponseDto,
  CoreMemberRecordResponseDto,
  CoreMemberListItemResponseDto,
  CoreMemberListResponseDto,
  RetiredCoreMemberResponseDto,
  PreparatoryMemberImportRowResponseDto,
  PreparatoryMemberImportReportResponseDto,
  ManagedMemberCreatedResponseDto,
  ManagedAccountSummaryResponseDto,
  ManagedMemberResponseDto,
  ManagedMemberListResponseDto,
  AdminPersonSummaryResponseDto,
  AdminCenterResponseDto,
  AdminAccountCenterSummaryResponseDto,
  OrganizationPositionResponseDto,
  CurrentOrganizationPermissionResponseDto,
  AdminCenterListResponseDto,
  AdminAccountResponseDto,
  AdminAccountQualificationResponseDto,
  AdminAccountListResponseDto,
  CenterLeadershipResponseDto,
  AuthorityAccountResponseDto,
] as const
