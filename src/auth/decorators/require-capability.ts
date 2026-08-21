import { SetMetadata } from '@nestjs/common'

export const REQUIRED_CAPABILITIES = 'auth:required-capabilities'

export const RequireCapability = (...values: string[]) =>
  SetMetadata(REQUIRED_CAPABILITIES, values)
