export interface OrganizationPositionActor {
  id: string
  requestId: string
}

export interface PositionAppointmentInput {
  expectedAccountVersion: number
  expectedMembershipVersion: number
}

export interface PositionRevocationInput {
  expectedPositionVersion: number
  reason?: string
}

export interface SetCoreMembershipInput {
  core: boolean
  expectedMembershipVersion: number
}

export interface HandoverCenterMinisterInput {
  expectedOutgoingPositionVersion: number
  expectedIncomingAccountVersion: number
  expectedIncomingMembershipVersion: number
  reason?: string
}

export interface PermissionProjection {
  accountId: string
  personId: string
  adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'
  adminCenterId: string | null
  version: number
}
