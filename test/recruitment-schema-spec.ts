import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { accountFixture, personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for recruitment schema integration tests')
}

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase =
  testDatabaseTarget.pathname === '/hsd_test' ||
  testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')
}

process.env.DATABASE_URL = testDatabaseUrl

async function seedRecruitmentDatabase(prisma: PrismaClient) {
  const person = await prisma.person.create({ data: personFixture('2026080501') })
  const media = await prisma.center.create({
    data: { slug: 'new-media', name: 'New Media' },
  })
  const planning = await prisma.center.create({
    data: { slug: 'tuowei-planning', name: 'Planning' },
  })
  const batch = await prisma.recruitmentBatch.create({
    data: {
      name: '2026 Autumn Recruitment',
      startAt: new Date('2026-08-05T00:00:00.000Z'),
      endAt: new Date('2026-08-12T00:00:00.000Z'),
    },
  })

  return { batch, person, media, planning }
}

async function createRecruitmentApplication(
  prisma: PrismaClient,
  batch: { id: string; name: string; version: number },
  person: { id: string },
) {
  return prisma.recruitmentApplication.create({
    data: {
      batchId: batch.id,
      personId: person.id,
      contact: '13800000000',
      acceptsAdjustment: true,
      batchNameSnapshot: batch.name,
      batchVersionAtSubmission: batch.version,
      applicantProfileSnapshot: {},
      centerConfigurationSnapshot: [],
    },
  })
}

describe('recruitment schema', () => {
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

  it('keeps exactly one application per person and batch with ordered unique preferences', async () => {
    const { batch, person, media, planning } = await seedRecruitmentDatabase(prisma)
    const application = await prisma.recruitmentApplication.create({
      data: {
        batchId: batch.id,
        personId: person.id,
        contact: '13800000000',
        acceptsAdjustment: true,
        batchNameSnapshot: batch.name,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: {
          name: person.name,
          studentId: person.studentId,
          grade: person.grade,
          className: person.className,
        },
        centerConfigurationSnapshot: [],
        preferences: {
          create: [
            {
              rank: 'FIRST',
              centerId: media.id,
              centerSnapshot: { slug: media.slug, name: media.name },
            },
            {
              rank: 'SECOND',
              centerId: planning.id,
              centerSnapshot: { slug: planning.slug, name: planning.name },
            },
          ],
        },
      },
    })

    await expect(
      prisma.recruitmentApplication.create({
        data: {
          batchId: batch.id,
          personId: person.id,
          contact: '13800000000',
          acceptsAdjustment: true,
          batchNameSnapshot: batch.name,
          batchVersionAtSubmission: 1,
          applicantProfileSnapshot: {},
          centerConfigurationSnapshot: [],
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' })

    const technology = await prisma.center.create({
      data: { slug: 'technology', name: 'Technology' },
    })

    await expect(
      prisma.recruitmentApplicationPreference.create({
        data: {
          applicationId: application.id,
          rank: 'FIRST',
          centerId: technology.id,
          centerSnapshot: {},
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects reusing a center at a different preference rank', async () => {
    const { batch, person, media } = await seedRecruitmentDatabase(prisma)
    const application = await prisma.recruitmentApplication.create({
      data: {
        batchId: batch.id,
        personId: person.id,
        contact: '13800000000',
        acceptsAdjustment: true,
        batchNameSnapshot: batch.name,
        batchVersionAtSubmission: batch.version,
        applicantProfileSnapshot: {},
        centerConfigurationSnapshot: [],
        preferences: {
          create: {
            rank: 'FIRST',
            centerId: media.id,
            centerSnapshot: { slug: media.slug, name: media.name },
          },
        },
      },
    })

    await expect(
      prisma.recruitmentApplicationPreference.create({
        data: {
          applicationId: application.id,
          rank: 'SECOND',
          centerId: media.id,
          centerSnapshot: { slug: media.slug, name: media.name },
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' })
  })

  it('rejects a batch whose end time is not after its start time', async () => {
    await expect(
      prisma.$executeRawUnsafe(`INSERT INTO recruitment_batches (id, name, start_at, end_at, timezone, lifecycle_status, manual_override, version, created_at, updated_at)
        VALUES (gen_random_uuid(), 'invalid', NOW(), NOW(), 'Asia/Shanghai', 'DRAFT', 'NONE', 1, NOW(), NOW())`),
    ).rejects.toThrow()
  })

  it('rejects overlapping published batch windows', async () => {
    await prisma.recruitmentBatch.create({
      data: {
        name: 'Published recruitment one',
        startAt: new Date('2026-09-01T00:00:00.000Z'),
        endAt: new Date('2026-09-10T00:00:00.000Z'),
        lifecycleStatus: 'PUBLISHED',
      },
    })

    await expect(
      prisma.recruitmentBatch.create({
        data: {
          name: 'Published recruitment two',
          startAt: new Date('2026-09-05T00:00:00.000Z'),
          endAt: new Date('2026-09-12T00:00:00.000Z'),
          lifecycleStatus: 'PUBLISHED',
        },
      }),
    ).rejects.toThrow()
  })

  it('restricts deleting a person referenced by an application', async () => {
    const { batch, person } = await seedRecruitmentDatabase(prisma)
    await createRecruitmentApplication(prisma, batch, person)

    await expect(prisma.person.delete({ where: { id: person.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting a batch referenced by an application', async () => {
    const { batch, person } = await seedRecruitmentDatabase(prisma)
    await createRecruitmentApplication(prisma, batch, person)

    await expect(prisma.recruitmentBatch.delete({ where: { id: batch.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting a batch referenced by an open-center row', async () => {
    const { batch, media } = await seedRecruitmentDatabase(prisma)
    await prisma.recruitmentBatchOpenCenter.create({
      data: { batchId: batch.id, centerId: media.id },
    })

    await expect(prisma.recruitmentBatch.delete({ where: { id: batch.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting a center referenced by an open-center row', async () => {
    const { batch, media } = await seedRecruitmentDatabase(prisma)
    await prisma.recruitmentBatchOpenCenter.create({
      data: { batchId: batch.id, centerId: media.id },
    })

    await expect(prisma.center.delete({ where: { id: media.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting a batch referenced by a responsible-account row', async () => {
    const { batch, person } = await seedRecruitmentDatabase(prisma)
    const account = await prisma.account.create({
      data: accountFixture(person.id, 'recruitment-owner'),
    })
    await prisma.recruitmentBatchResponsibleAccount.create({
      data: { batchId: batch.id, accountId: account.id },
    })

    await expect(prisma.recruitmentBatch.delete({ where: { id: batch.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting an account referenced by a responsible-account row', async () => {
    const { batch, person } = await seedRecruitmentDatabase(prisma)
    const account = await prisma.account.create({
      data: accountFixture(person.id, 'recruitment-owner'),
    })
    await prisma.recruitmentBatchResponsibleAccount.create({
      data: { batchId: batch.id, accountId: account.id },
    })

    await expect(prisma.account.delete({ where: { id: account.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('restricts deleting an application referenced by a preference', async () => {
    const { batch, person, media } = await seedRecruitmentDatabase(prisma)
    const application = await createRecruitmentApplication(prisma, batch, person)
    await prisma.recruitmentApplicationPreference.create({
      data: {
        applicationId: application.id,
        rank: 'FIRST',
        centerId: media.id,
        centerSnapshot: { slug: media.slug, name: media.name },
      },
    })

    await expect(
      prisma.recruitmentApplication.delete({ where: { id: application.id } }),
    ).rejects.toMatchObject({ code: 'P2003' })
  })

  it('restricts deleting a center referenced by a preference', async () => {
    const { batch, person, media } = await seedRecruitmentDatabase(prisma)
    const application = await createRecruitmentApplication(prisma, batch, person)
    await prisma.recruitmentApplicationPreference.create({
      data: {
        applicationId: application.id,
        rank: 'FIRST',
        centerId: media.id,
        centerSnapshot: { slug: media.slug, name: media.name },
      },
    })

    await expect(prisma.center.delete({ where: { id: media.id } })).rejects.toMatchObject({
      code: 'P2003',
    })
  })

  it('keeps one stable center-application preference index', async () => {
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'recruitment_application_preferences'
        AND indexdef LIKE '%(center_id, application_id)%'
      ORDER BY indexname
    `

    expect(indexes).toEqual([
      { indexname: 'recruitment_application_preferences_center_application_idx' },
    ])
  })
})
