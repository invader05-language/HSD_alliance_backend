import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

type OpenApiDocument = {
  paths: Record<string, Record<string, any>>
  components: { schemas: Record<string, any> }
}

const document = JSON.parse(readFileSync(new URL('../docs/contracts/openapi.snapshot.json', import.meta.url), 'utf8')) as OpenApiDocument

describe('password recovery OpenAPI contract', () => {
  it('publishes the public request with a generic 202 response', () => {
    const operation = document.paths['/api/v1/auth/password-recovery-requests'].post
    expect(operation.responses['202'].content['application/json'].schema.$ref)
      .toBe('#/components/schemas/PasswordRecoveryAcceptedResponseDto')
    expect(operation.security).toBeUndefined()
    expect(document.components.schemas.PasswordRecoveryAcceptedResponseDto.properties)
      .toEqual(expect.objectContaining({ accepted: expect.objectContaining({ type: 'boolean' }) }))
    expect(document.components.schemas.PasswordRecoveryAcceptedResponseDto.additionalProperties).toBe(false)
  })

  it('requires session security and CSRF on owner mutations', () => {
    const ownerPaths = [
      '/api/v1/admin/password-recovery-requests',
      '/api/v1/admin/password-recovery-requests/pending-count',
      '/api/v1/admin/password-recovery-requests/{requestId}',
      '/api/v1/admin/password-recovery-requests/{requestId}/reset-to-initial-password',
      '/api/v1/admin/password-recovery-requests/{requestId}/reject',
    ]
    for (const path of ownerPaths) {
      for (const operation of Object.values(document.paths[path])) {
        expect(operation.security, path).toEqual([{ sessionCookie: [] }])
      }
    }
    for (const path of ownerPaths.slice(3)) {
      const operation = document.paths[path].post
      expect(operation.parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ in: 'header', name: 'X-CSRF-Token', required: true }),
      ]))
    }
  })

  it('does not expose credential or network-secret fields in recovery schemas', () => {
    const schemaNames = Object.keys(document.components.schemas).filter((name) => name.includes('PasswordRecovery'))
    const forbidden = /passwordhash|initialpassword|sessiontoken|csrftoken|requestiphash|cookie|token/i
    for (const schemaName of schemaNames) {
      const properties = Object.keys(document.components.schemas[schemaName].properties ?? {})
      expect(properties.filter((property) => forbidden.test(property)), schemaName).toEqual([])
    }
  })
})
