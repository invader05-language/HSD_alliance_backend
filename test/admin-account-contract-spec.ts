import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const document = JSON.parse(readFileSync(new URL('../docs/contracts/openapi.snapshot.json', import.meta.url), 'utf8'))

describe('administrator account response contract', () => {
  it('uses the center summary projection returned by GET /admin/accounts', () => {
    const adminCenter = document.components.schemas.AdminAccountResponseDto.properties.adminCenter
    expect(adminCenter).toEqual(expect.objectContaining({
      nullable: true,
      allOf: [{ $ref: '#/components/schemas/AdminAccountCenterSummaryResponseDto' }],
    }))
    expect(document.components.schemas.AdminAccountCenterSummaryResponseDto.required)
      .toEqual(expect.arrayContaining(['id', 'slug', 'name', 'active']))
    expect(document.components.schemas.AdminAccountCenterSummaryResponseDto.required)
      .not.toContain('positions')
  })
})
