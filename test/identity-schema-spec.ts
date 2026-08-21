import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  accountFixture,
  personFixture,
  resetDatabase,
  seedOwnerActor,
} from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for identity schema integration tests')
}

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase =
  testDatabaseTarget.pathname === '/hsd_test' ||
  testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')
}

process.env.DATABASE_URL = testDatabaseUrl

describe('identity and access schema', () => {
  const prisma = new PrismaClient()

  beforeAll(async () => {
    await prisma.$connect()
  })

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('enforces one account per person and a globally unique login account', async () => {
    const person = await prisma.person.create({ data: personFixture('20260001') })
    await prisma.account.create({ data: accountFixture(person.id, '20260001') })

    await expect(
      prisma.account.create({ data: accountFixture(person.id, 'another-login') }),
    ).rejects.toMatchObject({ code: 'P2002' })

    const anotherPerson = await prisma.person.create({ data: personFixture('20260003') })
    await expect(
      prisma.account.create({ data: accountFixture(anotherPerson.id, '20260001') }),
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('enforces globally unique student IDs across people', async () => {
    await prisma.person.create({ data: personFixture('20260004') })

    await expect(
      prisma.person.create({ data: personFixture('20260004') }),
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('keeps preparatory identity separate from current center membership', async () => {
    const person = await prisma.person.create({ data: personFixture('20260002') })

    expect(person.status).toBe('PREPARATORY')
    expect(
      await prisma.centerMembership.findUnique({ where: { personId: person.id } }),
    ).toBeNull()
  })

  it('rejects a current center membership for a preparatory person', async () => {
    const person = await prisma.person.create({ data: personFixture('20260005') })
    const center = await prisma.center.create({
      data: { slug: 'test-center', name: 'Test Center' },
    })

    await expect(
      prisma.centerMembership.create({
        data: {
          personId: person.id,
          centerId: center.id,
          source: 'DIRECT_ENTRY',
        },
      }),
    ).rejects.toThrow('Current center memberships require a FORMAL_MEMBER person')
  })

  it('rejects changing a person with a current membership to preparatory', async () => {
    const person = await prisma.person.create({
      data: { ...personFixture('20260006'), status: 'FORMAL_MEMBER' },
    })
    const center = await prisma.center.create({
      data: { slug: 'test-center-2', name: 'Test Center 2' },
    })
    await prisma.centerMembership.create({
      data: {
        personId: person.id,
        centerId: center.id,
        source: 'DIRECT_ENTRY',
      },
    })

    await expect(
      prisma.person.update({ where: { id: person.id }, data: { status: 'PREPARATORY' } }),
    ).rejects.toThrow('Current center memberships require a FORMAL_MEMBER person')
  })

  it('idempotently returns an owner account linked to a formal person', async () => {
    const firstOwner = await seedOwnerActor(prisma)
    const secondOwner = await seedOwnerActor(prisma)

    expect(secondOwner).toMatchObject({
      id: firstOwner.id,
      adminLevel: 'OWNER',
      mustChangePassword: false,
    })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: firstOwner.personId } }))
      .toMatchObject({ status: 'FORMAL_MEMBER' })
  })
})
