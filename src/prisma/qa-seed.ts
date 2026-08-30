import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { Prisma, PrismaClient } from '@prisma/client'
import { PasswordService } from '../auth/password.service'

export interface QaSeedEnvironment extends Record<string, string | undefined> {
  ALLOW_TEST_SEED?: string
}

export interface QaSeedMigration {
  name: string
  checksum: string
}

export interface QaSeedOptions {
  migrations?: readonly QaSeedMigration[]
}

export interface QaSeedDatabase {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>
  $transaction<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>): Promise<T>
}

export interface QaSeedSummary {
  fixtureVersion: 1
  centers: number
  people: number
  recruitmentBatches: number
  contentDocuments: number
  publishedEntities: number
  mediaAssets: number
}

const QA_SUMMARY: QaSeedSummary = {
  fixtureVersion: 1,
  centers: 4,
  people: 8,
  recruitmentBatches: 3,
  contentDocuments: 2,
  publishedEntities: 7,
  mediaAssets: 7,
}

const FIXED = {
  past: new Date('2026-06-01T00:00:00.000Z'),
  published: new Date('2026-08-01T00:00:00.000Z'),
  openStart: new Date('2098-01-01T00:00:00.000Z'),
  openEnd: new Date('2099-12-31T23:59:59.000Z'),
  expired: new Date('2100-12-31T23:59:59.000Z'),
} as const

export async function runQaSeed(
  prisma: QaSeedDatabase,
  environment: QaSeedEnvironment = process.env,
  options: QaSeedOptions = {},
): Promise<QaSeedSummary> {
  if (environment.ALLOW_TEST_SEED !== 'true') {
    throw new Error('ALLOW_TEST_SEED=true is required before QA data may be written')
  }

  const databaseRows = await prisma.$queryRawUnsafe<Array<{ database: string }>>(
    'SELECT current_database() AS database',
  )
  if (databaseRows[0]?.database !== 'hsd_test') {
    throw new Error(`QA seed is restricted to hsd_test; current database is ${databaseRows[0]?.database ?? 'unknown'}`)
  }

  const unfinishedMigrations = await prisma.$queryRawUnsafe<Array<{ name: string }>>(`
    SELECT migration_name AS name
    FROM _prisma_migrations
    WHERE finished_at IS NULL
      AND rolled_back_at IS NULL
    ORDER BY migration_name
  `)
  if (unfinishedMigrations.length > 0) {
    throw new Error(`QA seed refuses an unfinished migration: ${unfinishedMigrations[0].name}`)
  }

  const appliedMigrations = await prisma.$queryRawUnsafe<Array<QaSeedMigration>>(`
    SELECT migration_name AS name, checksum
    FROM _prisma_migrations
    WHERE finished_at IS NOT NULL
      AND rolled_back_at IS NULL
    ORDER BY migration_name
  `)
  assertMigrationHistory(appliedMigrations, options.migrations ?? localMigrationManifest())

  const schemaReadiness = await prisma.$queryRawUnsafe<Array<{
    requiredTable: string | null
    requiredConstraint: string | null
  }>>(`
    SELECT
      to_regclass('public.help_documents')::text AS "requiredTable",
      (
        SELECT constraint_name
        FROM information_schema.table_constraints
        WHERE table_schema = 'public'
          AND table_name = 'organization_positions'
          AND constraint_name = 'organization_positions_type_scope_check'
          AND constraint_type = 'CHECK'
      ) AS "requiredConstraint"
  `)
  if (schemaReadiness[0]?.requiredTable !== 'help_documents'
    || schemaReadiness[0]?.requiredConstraint !== 'organization_positions_type_scope_check') {
    throw new Error('QA seed requires the current physical application schema and constraints')
  }

  return prisma.$transaction(async (transaction) => {
    await seedFixtureGraph(transaction)
    return { ...QA_SUMMARY }
  })
}

export function localMigrationManifest(): QaSeedMigration[] {
  const migrationsDirectory = resolve(process.cwd(), 'prisma', 'migrations')
  return readdirSync(migrationsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const sql = readFileSync(resolve(migrationsDirectory, entry.name, 'migration.sql'))
      return { name: entry.name, checksum: createHash('sha256').update(sql).digest('hex') }
    })
    .sort((left, right) => left.name.localeCompare(right.name))
}

function assertMigrationHistory(
  appliedMigrations: readonly QaSeedMigration[],
  expectedMigrations: readonly QaSeedMigration[],
): void {
  const applied = new Map(appliedMigrations.map((migration) => [migration.name, migration.checksum]))
  const expected = new Map(expectedMigrations.map((migration) => [migration.name, migration.checksum]))
  const missing = [...expected].filter(([name, checksum]) => applied.get(name) !== checksum)
  const extra = [...applied].filter(([name]) => !expected.has(name))
  if (missing.length > 0 || extra.length > 0 || applied.size !== appliedMigrations.length) {
    throw new Error('QA seed requires the exact local Prisma migration history and checksums')
  }
}

async function seedFixtureGraph(tx: Prisma.TransactionClient): Promise<void> {
  const centers = await seedCenters(tx)
  const people = await seedPeople(tx)
  const passwordHash = await new PasswordService().hash(randomBytes(32).toString('hex'))
  const accounts = await seedAccounts(tx, people, centers.baize.id, passwordHash)
  const memberships = await seedMemberships(tx, people, centers)
  await seedIdentityRelations(tx, people, accounts, centers, memberships)
  await seedRecruitment(tx, people, accounts, centers, memberships)

  const content = await seedContentShells(tx, accounts.owner.id, centers.baize.id)
  const project = await seedProjectShell(tx, accounts.owner.id, centers.baize.id)
  const activity = await seedActivityShell(tx, accounts.owner.id, centers.media.id)
  const gallery = await seedGalleryShell(tx, accounts.owner.id, centers.planning.id)
  const resources = await seedResourceShells(tx, accounts.owner.id, centers.talent.id)

  const media = await seedMedia(tx, accounts.owner.id, {
    contentId: content.news.id,
    projectId: project.id,
    activityId: activity.id,
    galleryId: gallery.id,
    resourceId: resources.member.id,
  }, centers)

  const contentRevisions = await seedContentRevisions(tx, content, accounts.owner.id, media.content.asset.id)
  const projectRevision = await seedProjectRevision(tx, project.id, accounts.owner.id, people.core.id, media.project)
  const activityRevision = await seedActivityRevision(tx, activity.id, accounts.owner.id, media.activity)
  const galleryRevision = await seedGalleryRevision(tx, gallery.id, accounts.owner.id, media.gallery)
  const resourceVersion = await seedResourceVersions(tx, resources, accounts.owner.id, media.resource.attachment.id)
  await seedActivityRegistration(tx, activity.id, accounts.member.id)
  await seedHelp(tx, accounts.owner.id)
  await seedHonorsAndGrowth(tx, people, accounts, centers)
  await seedImportAndOutbox(tx, accounts.owner.id, content.news.id, media.gallery.cover.attachment.id)
  await seedPortal(tx, accounts.owner.id, {
    flashId: content.flash.id,
    newsId: content.news.id,
    projectId: project.slug,
    activityId: activity.slug,
    galleryId: gallery.slug,
    resourceId: resources.public.slug,
    mediaAssetId: media.content.asset.id,
  })
  await seedProjectPosition(tx, people.core.id, project.id, accounts.owner.id)

  void contentRevisions
  void projectRevision
  void activityRevision
  void galleryRevision
  void resourceVersion
}

async function seedCenters(tx: Prisma.TransactionClient) {
  const definitions = {
    baize: ['qa-baize-development', 'QA 白泽开发中心'],
    media: ['qa-new-media', 'QA 新媒体中心'],
    planning: ['qa-tuowei-planning', 'QA 拓维策划中心'],
    talent: ['qa-talent-development', 'QA 人才发展中心'],
  } as const
  const result = {} as Record<keyof typeof definitions, { id: string; slug: string; name: string }>
  for (const [key, [slug, name]] of Object.entries(definitions) as Array<[
    keyof typeof definitions,
    readonly [string, string],
  ]>) {
    const existing = await tx.center.findUnique({ where: { slug } })
    if (existing) assertEqual(`center ${slug} name`, existing.name, name)
    result[key] = await tx.center.upsert({
      where: { slug },
      update: { name, active: true },
      create: { slug, name, active: true },
    })
  }
  return result
}

async function seedPeople(tx: Prisma.TransactionClient) {
  const definitions = {
    owner: ['qa-owner-0001', 'QA 负责人', 'FORMAL_MEMBER'],
    admin: ['qa-admin-0001', 'QA 管理员', 'FORMAL_MEMBER'],
    centerAdmin: ['qa-center-admin-0001', 'QA 中心管理员', 'FORMAL_MEMBER'],
    member: ['qa-member-0001', 'QA 正式成员', 'FORMAL_MEMBER'],
    preparatory: ['qa-preparatory-0001', 'QA 预备成员', 'PREPARATORY'],
    core: ['qa-core-0001', 'QA 公开核心成员', 'FORMAL_MEMBER'],
    admitted: ['qa-applicant-admitted-0001', 'QA 录取成员', 'FORMAL_MEMBER'],
    rejected: ['qa-applicant-rejected-0001', 'QA 未录取申请人', 'NOT_ADMITTED'],
  } as const
  const result = {} as Record<keyof typeof definitions, { id: string; studentId: string }>
  for (const [key, [studentId, name, status]] of Object.entries(definitions) as Array<[
    keyof typeof definitions,
    readonly [string, string, Prisma.PersonCreateInput['status']],
  ]>) {
    result[key] = await tx.person.upsert({
      where: { studentId },
      update: {
        name,
        grade: '2026',
        className: 'QA 合成数据班',
        contact: `${studentId}@invalid.example`,
        bio: '仅用于 hsd_test 页面与接口验证的合成资料。',
        publicProfileEnabled: key === 'core' || key === 'admitted',
        baizeDirection: key === 'core' ? 'BACKEND_ARCHITECTURE' : null,
        status,
      },
      create: {
        studentId,
        name,
        grade: '2026',
        className: 'QA 合成数据班',
        contact: `${studentId}@invalid.example`,
        bio: '仅用于 hsd_test 页面与接口验证的合成资料。',
        publicProfileEnabled: key === 'core' || key === 'admitted',
        baizeDirection: key === 'core' ? 'BACKEND_ARCHITECTURE' : null,
        status,
      },
    })
  }
  return result
}

async function seedAccounts(
  tx: Prisma.TransactionClient,
  people: Awaited<ReturnType<typeof seedPeople>>,
  adminCenterId: string,
  passwordHash: string,
) {
  const definitions = {
    owner: ['qa-owner', people.owner.id, 'OWNER', null],
    admin: ['qa-admin', people.admin.id, 'ADMIN', null],
    centerAdmin: ['qa-center-admin', people.centerAdmin.id, 'ADMIN', adminCenterId],
    member: ['qa-member', people.member.id, 'MEMBER', null],
    core: ['qa-core-member', people.core.id, 'MEMBER', null],
  } as const
  const result = {} as Record<keyof typeof definitions, { id: string; username: string }>
  for (const [key, [username, personId, adminLevel, scopedCenterId]] of Object.entries(definitions) as Array<[
    keyof typeof definitions,
    readonly [string, string, Prisma.AccountCreateInput['adminLevel'], string | null],
  ]>) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "accounts" WHERE "username" = ${username} FOR UPDATE`)
    const existing = await tx.account.findUnique({ where: { username } })
    if (existing) {
      assertEqual(`account ${username} person`, existing.personId, personId)
      assertEqual(`account ${username} admin level`, existing.adminLevel, adminLevel)
      assertEqual(`account ${username} admin center`, existing.adminCenterId, scopedCenterId)
    }
    result[key] = await tx.account.upsert({
      where: { username },
      update: { status: 'ENABLED', adminLevel, adminCenterId: scopedCenterId, mustChangePassword: true },
      create: {
        username,
        personId,
        passwordHash,
        status: 'ENABLED',
        adminLevel,
        adminCenterId: scopedCenterId,
        mustChangePassword: true,
      },
    })
  }
  return result
}

async function seedMemberships(
  tx: Prisma.TransactionClient,
  people: Awaited<ReturnType<typeof seedPeople>>,
  centers: Awaited<ReturnType<typeof seedCenters>>,
) {
  const definitions = {
    owner: [people.owner.id, centers.baize.id, 'CORE', 'DIRECT_ENTRY'],
    admin: [people.admin.id, centers.media.id, 'REGULAR', 'DIRECT_ENTRY'],
    centerAdmin: [people.centerAdmin.id, centers.baize.id, 'CORE', 'DIRECT_ENTRY'],
    member: [people.member.id, centers.planning.id, 'REGULAR', 'DIRECT_ENTRY'],
    core: [people.core.id, centers.baize.id, 'CORE', 'DIRECT_ENTRY'],
    admitted: [people.admitted.id, centers.talent.id, 'REGULAR', 'ADJUSTMENT'],
  } as const
  const result = {} as Record<keyof typeof definitions, { id: string; personId: string; centerId: string }>
  for (const [key, [personId, centerId, duty, source]] of Object.entries(definitions) as Array<[
    keyof typeof definitions,
    readonly [string, string, Prisma.CenterMembershipCreateInput['duty'], Prisma.CenterMembershipCreateInput['source']],
  ]>) {
    const existing = await tx.centerMembership.findUnique({ where: { personId } })
    if (existing) assertEqual(`membership ${personId} center`, existing.centerId, centerId)
    result[key] = await tx.centerMembership.upsert({
      where: { personId },
      update: { duty, source, endedAt: null },
      create: { personId, centerId, duty, source, joinedAt: FIXED.past },
    })
  }
  return result
}

async function seedIdentityRelations(
  tx: Prisma.TransactionClient,
  people: Awaited<ReturnType<typeof seedPeople>>,
  accounts: Awaited<ReturnType<typeof seedAccounts>>,
  centers: Awaited<ReturnType<typeof seedCenters>>,
  memberships: Awaited<ReturnType<typeof seedMemberships>>,
) {
  await tx.coreMemberRelation.upsert({
    where: { personId: people.core.id },
    update: { roleTitle: 'QA 核心成员', sortOrder: 10, retiredAt: null },
    create: { personId: people.core.id, roleTitle: 'QA 核心成员', sortOrder: 10, createdByAccountId: accounts.owner.id },
  })
  const leadership = await tx.centerLeadership.findUnique({ where: { centerId: centers.baize.id } })
  if (leadership) assertEqual('QA center leadership person', leadership.personId, people.centerAdmin.id)
  await tx.centerLeadership.upsert({
    where: { centerId: centers.baize.id },
    update: {},
    create: { centerId: centers.baize.id, personId: people.centerAdmin.id, appointedByAccountId: accounts.owner.id },
  })
  await upsertPosition(tx, 'qa-alliance-owner', {
    personId: people.owner.id,
    type: 'ALLIANCE_OWNER',
    centerId: null,
    projectId: null,
    appointedByAccountId: accounts.owner.id,
  })
  await upsertPosition(tx, 'qa-baize-minister', {
    personId: people.centerAdmin.id,
    type: 'CENTER_MINISTER',
    centerId: centers.baize.id,
    projectId: null,
    appointedByAccountId: accounts.owner.id,
  })
  await tx.publicMemberProjection.upsert({
    where: { personId: people.core.id },
    update: { membershipId: memberships.core.id, centerId: centers.baize.id, publishedAt: FIXED.published },
    create: {
      personId: people.core.id,
      membershipId: memberships.core.id,
      centerId: centers.baize.id,
      publishedAt: FIXED.published,
    },
  })
  await tx.auditEvent.upsert({
    where: { id: qaUuid('audit-seed') },
    update: { after: { marker: 'qa-seed-v1' } },
    create: {
      id: qaUuid('audit-seed'),
      actorAccountId: accounts.owner.id,
      actorType: 'ACCOUNT',
      action: 'qa.fixture.seeded',
      targetType: 'qa_fixture',
      targetId: 'qa-fixture-v1',
      after: { marker: 'qa-seed-v1' },
      reason: 'Synthetic QA coverage fixture',
      requestId: 'qa-seed-request-v1',
      createdAt: FIXED.published,
    },
  })
}

async function seedRecruitment(
  tx: Prisma.TransactionClient,
  people: Awaited<ReturnType<typeof seedPeople>>,
  accounts: Awaited<ReturnType<typeof seedAccounts>>,
  centers: Awaited<ReturnType<typeof seedCenters>>,
  memberships: Awaited<ReturnType<typeof seedMemberships>>,
) {
  const overlappingNonQaBatch = await tx.recruitmentBatch.findFirst({
    where: {
      id: { not: qaUuid('recruitment-batch-open') },
      lifecycleStatus: 'PUBLISHED',
      startAt: { lt: FIXED.openEnd },
      endAt: { gt: FIXED.openStart },
    },
    select: { id: true },
  })
  if (overlappingNonQaBatch) {
    throw new Error('QA recruitment window overlaps a non-QA published batch; refusing to modify existing data')
  }
  const openBatch = await upsertBatch(tx, 'open', {
    name: 'qa-open-recruitment',
    startAt: FIXED.openStart,
    endAt: FIXED.openEnd,
    lifecycleStatus: 'PUBLISHED',
    manualOverride: 'FORCE_OPEN',
    publishedAt: FIXED.published,
    actualOpenedAt: FIXED.published,
  })
  await upsertBatch(tx, 'paused', {
    name: 'qa-paused-recruitment',
    startAt: new Date('2024-01-01T00:00:00.000Z'),
    endAt: new Date('2024-02-01T00:00:00.000Z'),
    lifecycleStatus: 'PUBLISHED',
    manualOverride: 'PAUSED',
    publishedAt: FIXED.published,
  })
  await upsertBatch(tx, 'closed', {
    name: 'qa-closed-recruitment',
    startAt: new Date('2025-01-01T00:00:00.000Z'),
    endAt: new Date('2025-02-01T00:00:00.000Z'),
    lifecycleStatus: 'CLOSED',
    manualOverride: 'FORCE_CLOSED',
    publishedAt: new Date('2025-01-01T00:00:00.000Z'),
    closedAt: new Date('2025-02-01T00:00:00.000Z'),
  })

  for (const center of Object.values(centers)) {
    await tx.recruitmentBatchOpenCenter.upsert({
      where: { batchId_centerId: { batchId: openBatch.id, centerId: center.id } },
      update: {},
      create: { batchId: openBatch.id, centerId: center.id },
    })
  }
  await tx.recruitmentBatchResponsibleAccount.upsert({
    where: { batchId_accountId: { batchId: openBatch.id, accountId: accounts.centerAdmin.id } },
    update: {},
    create: { batchId: openBatch.id, accountId: accounts.centerAdmin.id },
  })

  const admittedApplication = await upsertApplication(tx, openBatch, people.admitted.id, 'admitted', true)
  const rejectedApplication = await upsertApplication(tx, openBatch, people.rejected.id, 'rejected', false)
  const centerOrder = [centers.baize, centers.media, centers.talent] as const
  const ranks = ['FIRST', 'SECOND', 'THIRD'] as const
  for (let index = 0; index < ranks.length; index += 1) {
    await tx.recruitmentApplicationPreference.upsert({
      where: { applicationId_rank: { applicationId: admittedApplication.id, rank: ranks[index] } },
      update: { centerId: centerOrder[index].id, centerSnapshot: centerSnapshot(centerOrder[index]) },
      create: {
        applicationId: admittedApplication.id,
        rank: ranks[index],
        centerId: centerOrder[index].id,
        centerSnapshot: centerSnapshot(centerOrder[index]),
      },
    })
  }
  await tx.recruitmentApplicationPreference.upsert({
    where: { applicationId_rank: { applicationId: rejectedApplication.id, rank: 'FIRST' } },
    update: { centerId: centers.planning.id, centerSnapshot: centerSnapshot(centers.planning) },
    create: {
      applicationId: rejectedApplication.id,
      rank: 'FIRST',
      centerId: centers.planning.id,
      centerSnapshot: centerSnapshot(centers.planning),
    },
  })
  await tx.recruitmentAssessmentBatch.upsert({
    where: { batchId: openBatch.id },
    update: { currentRound: 2, status: 'PUBLISHED', publishedAt: FIXED.published },
    create: { batchId: openBatch.id, currentRound: 2, status: 'PUBLISHED', publishedAt: FIXED.published },
  })
  await upsertRound(tx, openBatch.id, admittedApplication.id, 1, 'PASSED', accounts.admin.id)
  await upsertRound(tx, openBatch.id, admittedApplication.id, 2, 'PASSED', accounts.admin.id)
  await upsertRound(tx, openBatch.id, rejectedApplication.id, 1, 'FAILED', accounts.admin.id)
  await tx.recruitmentAdjustmentProposal.upsert({
    where: { applicationId: admittedApplication.id },
    update: { targetCenterId: centers.talent.id, suggestedByAccountId: accounts.admin.id },
    create: {
      batchId: openBatch.id,
      applicationId: admittedApplication.id,
      targetCenterId: centers.talent.id,
      suggestedByAccountId: accounts.admin.id,
    },
  })
  await tx.recruitmentAdjustmentDecision.upsert({
    where: { applicationId: admittedApplication.id },
    update: { decision: 'ADMITTED', targetCenterId: centers.talent.id, decidedByAccountId: accounts.admin.id },
    create: {
      batchId: openBatch.id,
      applicationId: admittedApplication.id,
      decision: 'ADMITTED',
      targetCenterId: centers.talent.id,
      decidedByAccountId: accounts.admin.id,
    },
  })
  const admittedResult = await tx.recruitmentFinalResult.upsert({
    where: { applicationId: admittedApplication.id },
    update: {
      decision: 'ADMITTED',
      finalCenterId: centers.talent.id,
      admissionSource: 'ADJUSTMENT',
      publishedAt: FIXED.published,
    },
    create: {
      batchId: openBatch.id,
      applicationId: admittedApplication.id,
      personId: people.admitted.id,
      decision: 'ADMITTED',
      finalCenterId: centers.talent.id,
      admissionSource: 'ADJUSTMENT',
      publishedAt: FIXED.published,
    },
  })
  await tx.recruitmentFinalResult.upsert({
    where: { applicationId: rejectedApplication.id },
    update: { decision: 'NOT_ADMITTED', finalCenterId: null, admissionSource: null, publishedAt: FIXED.published },
    create: {
      batchId: openBatch.id,
      applicationId: rejectedApplication.id,
      personId: people.rejected.id,
      decision: 'NOT_ADMITTED',
      publishedAt: FIXED.published,
    },
  })
  await tx.publicMemberProjection.upsert({
    where: { personId: people.admitted.id },
    update: {
      membershipId: memberships.admitted.id,
      recruitmentFinalResultId: admittedResult.id,
      centerId: centers.talent.id,
      publishedAt: FIXED.published,
    },
    create: {
      personId: people.admitted.id,
      membershipId: memberships.admitted.id,
      recruitmentFinalResultId: admittedResult.id,
      centerId: centers.talent.id,
      publishedAt: FIXED.published,
    },
  })
}

async function upsertBatch(tx: Prisma.TransactionClient, key: string, data: Prisma.RecruitmentBatchUncheckedCreateInput) {
  const id = qaUuid(`recruitment-batch-${key}`)
  return tx.recruitmentBatch.upsert({ where: { id }, update: data, create: { id, ...data } })
}

async function upsertApplication(
  tx: Prisma.TransactionClient,
  batch: { id: string; name: string; version: number },
  personId: string,
  key: string,
  acceptsAdjustment: boolean,
) {
  const id = qaUuid(`recruitment-application-${key}`)
  const data = {
    batchId: batch.id,
    personId,
    contact: `qa-${key}@invalid.example`,
    acceptsAdjustment,
    status: 'COMPLETED' as const,
    batchNameSnapshot: batch.name,
    batchVersionAtSubmission: batch.version,
    applicantProfileSnapshot: { marker: `qa-${key}`, synthetic: true },
    centerConfigurationSnapshot: { marker: 'qa-four-centers', synthetic: true },
    completedAt: FIXED.published,
  }
  const existing = await tx.recruitmentApplication.findUnique({ where: { id } })
  if (existing) {
    assertEqual(`application ${key} batch`, existing.batchId, batch.id)
    assertEqual(`application ${key} person`, existing.personId, personId)
  }
  return tx.recruitmentApplication.upsert({ where: { id }, update: data, create: { id, ...data } })
}

async function upsertRound(
  tx: Prisma.TransactionClient,
  batchId: string,
  applicationId: string,
  round: number,
  outcome: 'PASSED' | 'FAILED',
  accountId: string,
) {
  return tx.recruitmentRoundResult.upsert({
    where: { applicationId_round: { applicationId, round } },
    update: { outcome, internalNote: 'QA synthetic assessment', enteredByAccountId: accountId },
    create: { batchId, applicationId, round, outcome, internalNote: 'QA synthetic assessment', enteredByAccountId: accountId },
  })
}

async function seedContentShells(tx: Prisma.TransactionClient, accountId: string, centerId: string) {
  return {
    flash: await upsertContentShell(tx, 'qa-home-flash', 'FLASH', accountId, null),
    news: await upsertContentShell(tx, 'qa-home-news', 'ARTICLE', accountId, centerId),
  }
}

async function upsertContentShell(
  tx: Prisma.TransactionClient,
  slug: string,
  kind: 'FLASH' | 'ARTICLE',
  accountId: string,
  centerId: string | null,
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "content_documents" WHERE "slug" = ${slug} FOR UPDATE`)
  const existing = await tx.contentDocument.findUnique({ where: { slug } })
  if (existing) {
    assertEqual(`content ${slug} center`, existing.centerId, centerId)
    assertEqual(`content ${slug} kind`, existing.kind, kind)
    assertEqual(`content ${slug} creator`, existing.createdByAccountId, accountId)
  }
  return tx.contentDocument.upsert({
    where: { slug },
    update: { kind, status: 'PUBLISHED', publishedAt: FIXED.published, publishedByAccountId: accountId },
    create: {
      slug,
      kind,
      centerId,
      status: 'PUBLISHED',
      createdByAccountId: accountId,
      approvedAt: FIXED.published,
      approvedByAccountId: accountId,
      publishedAt: FIXED.published,
      publishedByAccountId: accountId,
    },
  })
}

async function seedContentRevisions(
  tx: Prisma.TransactionClient,
  content: Awaited<ReturnType<typeof seedContentShells>>,
  accountId: string,
  mediaAssetId: string,
) {
  const flash = await upsertContentRevision(tx, content.flash.id, accountId, {
    title: 'QA 首页快讯',
    summary: '合成快讯摘要',
    blocks: [{ type: 'paragraph', text: 'QA synthetic flash content' }],
  })
  const news = await upsertContentRevision(tx, content.news.id, accountId, {
    title: 'QA 首页新闻',
    summary: '合成新闻摘要',
    blocks: [{ type: 'paragraph', text: 'QA synthetic news content' }],
  })
  assertPointerOwnership('content qa-home-flash working revision', content.flash.workingRevisionId, flash.id)
  assertPointerOwnership('content qa-home-flash published revision', content.flash.publishedRevisionId, flash.id)
  assertPointerOwnership('content qa-home-news working revision', content.news.workingRevisionId, news.id)
  assertPointerOwnership('content qa-home-news published revision', content.news.publishedRevisionId, news.id)
  await tx.contentDocument.update({ where: { id: content.flash.id }, data: { workingRevisionId: flash.id, publishedRevisionId: flash.id } })
  await tx.contentDocument.update({ where: { id: content.news.id }, data: { workingRevisionId: news.id, publishedRevisionId: news.id } })
  await tx.contentPublishedMediaReference.upsert({
    where: { revisionId_assetId: { revisionId: news.id, assetId: mediaAssetId } },
    update: {},
    create: { revisionId: news.id, assetId: mediaAssetId },
  })
  return { flash, news }
}

async function upsertContentRevision(
  tx: Prisma.TransactionClient,
  documentId: string,
  accountId: string,
  data: { title: string; summary: string; blocks: Prisma.InputJsonValue },
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "content_revisions" WHERE "document_id" = ${documentId}::uuid AND "revision_number" = 1 FOR UPDATE`)
  const existing = await tx.contentRevision.findUnique({ where: { documentId_revisionNumber: { documentId, revisionNumber: 1 } } })
  if (existing) assertEqual(`content revision ${documentId} creator`, existing.createdByAccountId, accountId)
  return tx.contentRevision.upsert({
    where: { documentId_revisionNumber: { documentId, revisionNumber: 1 } },
    update: { ...data, publishedBlocks: data.blocks },
    create: { documentId, revisionNumber: 1, ...data, publishedBlocks: data.blocks, createdByAccountId: accountId },
  })
}

async function seedProjectShell(tx: Prisma.TransactionClient, accountId: string, centerId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "projects" WHERE "slug" = 'qa-public-project' FOR UPDATE`)
  return upsertPublicationShell(tx.project, 'qa-public-project', centerId, accountId)
}

async function seedActivityShell(tx: Prisma.TransactionClient, accountId: string, centerId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activities" WHERE "slug" = 'qa-public-activity' FOR UPDATE`)
  const activity = await upsertPublicationShell(tx.activity, 'qa-public-activity', centerId, accountId)
  return tx.activity.update({ where: { id: activity.id }, data: { registrationOpen: true } })
}

async function seedGalleryShell(tx: Prisma.TransactionClient, accountId: string, centerId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "galleries" WHERE "slug" = 'qa-public-gallery' FOR UPDATE`)
  return upsertPublicationShell(tx.gallery, 'qa-public-gallery', centerId, accountId)
}

async function seedResourceShells(tx: Prisma.TransactionClient, accountId: string, centerId: string) {
  const publicResource = await upsertResourceShell(tx, 'qa-public-resource', accountId, centerId, {
    title: 'QA 公开资源', summary: '合成的公开文章资源', kind: 'ARTICLE', format: 'WEB',
  })
  const memberResource = await upsertResourceShell(tx, 'qa-member-resource', accountId, centerId, {
    title: 'QA 成员资源', summary: '合成的受限下载资源', kind: 'PDF', format: 'PDF',
  })
  return { public: publicResource, member: memberResource }
}

async function upsertResourceShell(
  tx: Prisma.TransactionClient,
  slug: string,
  accountId: string,
  centerId: string,
  definition: Pick<Prisma.ResourceUncheckedCreateInput, 'title' | 'summary' | 'kind' | 'format'>,
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "resources" WHERE "slug" = ${slug} FOR UPDATE`)
  const existing = await tx.resource.findUnique({ where: { slug } })
  if (existing) {
    assertEqual(`resource ${slug} center`, existing.centerId, centerId)
    assertEqual(`resource ${slug} creator`, existing.createdByAccountId, accountId)
    assertEqual(`resource ${slug} kind`, existing.kind, definition.kind)
    assertEqual(`resource ${slug} format`, existing.format, definition.format)
  }
  return tx.resource.upsert({
    where: { slug },
    update: {
      ...definition,
      status: 'PUBLISHED',
      publishedAt: FIXED.published,
    },
    create: {
      slug,
      centerId,
      ...definition,
      status: 'PUBLISHED',
      createdByAccountId: accountId,
      publishedAt: FIXED.published,
    },
  })
}

type PublicationDelegate = {
  findUnique(args: { where: { slug: string } }): Promise<{
    id: string; centerId: string; slug: string; createdByAccountId: string
    workingRevisionId: string | null; publishedRevisionId: string | null
  } | null>
  upsert(args: unknown): Promise<{
    id: string; centerId: string; slug: string; createdByAccountId: string
    workingRevisionId: string | null; publishedRevisionId: string | null
  }>
}

async function upsertPublicationShell(
  delegate: PublicationDelegate,
  slug: string,
  centerId: string,
  accountId: string,
) {
  const existing = await delegate.findUnique({ where: { slug } })
  if (existing) {
    assertEqual(`${slug} center`, existing.centerId, centerId)
    assertEqual(`${slug} creator`, existing.createdByAccountId, accountId)
  }
  return delegate.upsert({
    where: { slug },
    update: { status: 'PUBLISHED', publishedAt: FIXED.published },
    create: { slug, centerId, status: 'PUBLISHED', createdByAccountId: accountId, publishedAt: FIXED.published },
  })
}

async function seedMedia(
  tx: Prisma.TransactionClient,
  accountId: string,
  owners: { contentId: string; projectId: string; activityId: string; galleryId: string; resourceId: string },
  centers: Awaited<ReturnType<typeof seedCenters>>,
) {
  return {
    content: await upsertMedia(tx, 'content-image', accountId, centers.baize.id, 'IMAGE', 'CONTENT', owners.contentId, 'VISUAL'),
    project: await upsertMedia(tx, 'project-image', accountId, centers.baize.id, 'IMAGE', 'PROJECT', owners.projectId, 'COVER'),
    activity: {
      cover: await upsertMedia(tx, 'activity-cover', accountId, centers.media.id, 'IMAGE', 'ACTIVITY', owners.activityId, 'COVER'),
      detail: await upsertMedia(tx, 'activity-video', accountId, centers.media.id, 'VIDEO', 'ACTIVITY', owners.activityId, 'DETAIL'),
    },
    gallery: {
      cover: await upsertMedia(tx, 'gallery-image', accountId, centers.planning.id, 'IMAGE', 'GALLERY', owners.galleryId, 'COVER'),
      detail: await upsertMedia(tx, 'gallery-detail', accountId, centers.planning.id, 'IMAGE', 'GALLERY', owners.galleryId, 'DETAIL'),
    },
    resource: await upsertMedia(tx, 'resource-file-preview', accountId, centers.talent.id, 'IMAGE', 'RESOURCE', owners.resourceId, 'DETAIL'),
  }
}

async function upsertMedia(
  tx: Prisma.TransactionClient,
  key: string,
  accountId: string,
  centerId: string,
  kind: 'IMAGE' | 'VIDEO',
  ownerType: 'CONTENT' | 'PROJECT' | 'ACTIVITY' | 'GALLERY' | 'RESOURCE',
  ownerId: string,
  role: 'COVER' | 'DETAIL' | 'VISUAL',
) {
  const objectKey = `qa-seed/${key}.bin`
  const checksum = createHash('sha256').update(`qa-synthetic-${key}`).digest('hex')
  const fileName = `qa-${key}.${kind === 'IMAGE' ? 'png' : 'mp4'}`
  const mimeType = kind === 'IMAGE' ? 'image/png' : 'video/mp4'
  const storageUploadId = `qa-storage-upload-${key}`
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "uploads" WHERE "object_key" = ${objectKey} FOR UPDATE`)
  const existingUpload = await tx.upload.findUnique({ where: { objectKey } })
  if (existingUpload) {
    assertEqual(`upload ${key} center`, existingUpload.centerId, centerId)
    assertEqual(`upload ${key} creator`, existingUpload.createdByAccountId, accountId)
    assertEqual(`upload ${key} file name`, existingUpload.fileName, fileName)
    assertEqual(`upload ${key} MIME type`, existingUpload.declaredMimeType, mimeType)
    assertEqual(`upload ${key} byte size`, existingUpload.declaredByteSize, 1024)
    assertEqual(`upload ${key} checksum`, existingUpload.checksumSha256, checksum)
    assertEqual(`upload ${key} kind`, existingUpload.kind, kind)
    assertEqual(`upload ${key} object key`, existingUpload.objectKey, objectKey)
    assertEqual(`upload ${key} storage upload`, existingUpload.storageUploadId, storageUploadId)
    assertDateEqual(`upload ${key} expiry`, existingUpload.expiresAt, FIXED.expired)
  }
  const upload = await tx.upload.upsert({
    where: { objectKey },
    update: { status: 'READY', completedAt: FIXED.published },
    create: {
      centerId,
      createdByAccountId: accountId,
      fileName,
      declaredMimeType: mimeType,
      declaredByteSize: 1024,
      checksumSha256: checksum,
      kind,
      status: 'READY',
      objectKey,
      storageUploadId,
      expiresAt: FIXED.expired,
      completedAt: FIXED.published,
    },
  })
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_assets" WHERE "upload_id" = ${upload.id}::uuid FOR UPDATE`)
  const existingAsset = await tx.mediaAsset.findUnique({ where: { uploadId: upload.id } })
  if (existingAsset) {
    assertEqual(`media ${key} upload`, existingAsset.uploadId, upload.id)
    assertEqual(`media ${key} center`, existingAsset.centerId, centerId)
    assertEqual(`media ${key} kind`, existingAsset.kind, kind)
    assertEqual(`media ${key} MIME type`, existingAsset.mimeType, mimeType)
    assertEqual(`media ${key} byte size`, existingAsset.byteSize, 1024)
    assertEqual(`media ${key} checksum`, existingAsset.checksumSha256, checksum)
    assertEqual(`media ${key} object key`, existingAsset.objectKey, objectKey)
    assertEqual(`media ${key} safe object key`, existingAsset.safeObjectKey, `qa-seed/safe/${key}.bin`)
    assertEqual(`media ${key} thumbnail key`, existingAsset.thumbnailObjectKey, `qa-seed/thumb/${key}.jpg`)
  }
  const asset = await tx.mediaAsset.upsert({
    where: { uploadId: upload.id },
    update: { status: 'READY' },
    create: {
      uploadId: upload.id,
      centerId,
      kind,
      mimeType,
      byteSize: 1024,
      checksumSha256: checksum,
      objectKey,
      safeObjectKey: `qa-seed/safe/${key}.bin`,
      thumbnailObjectKey: `qa-seed/thumb/${key}.jpg`,
      status: 'READY',
    },
  })
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_attachments" WHERE "upload_id" = ${upload.id}::uuid FOR UPDATE`)
  const existingAttachment = await tx.mediaAttachment.findUnique({ where: { uploadId: upload.id } })
  if (existingAttachment) {
    assertEqual(`attachment ${key} upload`, existingAttachment.uploadId, upload.id)
    assertEqual(`attachment ${key} asset`, existingAttachment.assetId, asset.id)
    assertEqual(`attachment ${key} center`, existingAttachment.centerId, centerId)
    assertEqual(`attachment ${key} owner type`, existingAttachment.ownerType, ownerType)
    assertEqual(`attachment ${key} owner`, existingAttachment.ownerId, ownerId)
    assertEqual(`attachment ${key} role`, existingAttachment.role, role)
    assertEqual(`attachment ${key} kind`, existingAttachment.kind, kind)
  }
  const attachment = await tx.mediaAttachment.upsert({
    where: { uploadId: upload.id },
    update: {
      title: `QA ${key}`,
      caption: 'Synthetic QA media metadata; binary object is not seeded.',
      alt: `QA ${key}`,
      status: 'READY',
    },
    create: {
      uploadId: upload.id,
      assetId: asset.id,
      centerId,
      ownerType,
      ownerId,
      role,
      kind,
      title: `QA ${key}`,
      caption: 'Synthetic QA media metadata; binary object is not seeded.',
      alt: `QA ${key}`,
      aspect: kind === 'VIDEO' ? 'WIDE' : 'LANDSCAPE',
      sortOrder: 0,
      status: 'READY',
    },
  })
  return { upload, asset, attachment }
}

async function seedProjectRevision(
  tx: Prisma.TransactionClient,
  projectId: string,
  accountId: string,
  memberId: string,
  media: Awaited<ReturnType<typeof upsertMedia>>,
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "project_revisions" WHERE "project_id" = ${projectId}::uuid AND "revision_number" = 1 FOR UPDATE`)
  const existingRevision = await tx.projectRevision.findUnique({ where: { projectId_revisionNumber: { projectId, revisionNumber: 1 } } })
  if (existingRevision) assertEqual('project revision creator', existingRevision.createdByAccountId, accountId)
  const revision = await tx.projectRevision.upsert({
    where: { projectId_revisionNumber: { projectId, revisionNumber: 1 } },
    update: {
      title: 'QA 公开项目',
      description: '合成项目详情',
      coverAttachmentId: media.attachment.id,
      detailAttachmentIds: [],
      publicSnapshot: projectPublicSnapshot(media),
    },
    create: {
      projectId,
      revisionNumber: 1,
      title: 'QA 公开项目',
      category: 'AI_APPLICATION',
      year: '2026',
      description: '合成项目详情',
      achievement: '用于 QA 路由与关系验证',
      projectStage: '已发布',
      challenge: '稳定覆盖公开读取',
      solution: '确定性 fixture graph',
      coverAttachmentId: media.attachment.id,
      detailAttachmentIds: [],
      publicSnapshot: projectPublicSnapshot(media),
      createdByAccountId: accountId,
    },
  })
  await tx.projectRevisionMember.upsert({
    where: { revisionId_personId: { revisionId: revision.id, personId: memberId } },
    update: { sortOrder: 0 },
    create: { revisionId: revision.id, personId: memberId, sortOrder: 0 },
  })
  await tx.projectPublishedMediaReference.upsert({
    where: { revisionId_assetId: { revisionId: revision.id, assetId: media.asset.id } },
    update: {},
    create: { revisionId: revision.id, assetId: media.asset.id },
  })
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId } })
  assertPointerOwnership('project working revision', project.workingRevisionId, revision.id)
  assertPointerOwnership('project published revision', project.publishedRevisionId, revision.id)
  await tx.project.update({ where: { id: projectId }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
  return revision
}

async function seedActivityRevision(
  tx: Prisma.TransactionClient,
  activityId: string,
  accountId: string,
  media: { cover: Awaited<ReturnType<typeof upsertMedia>>; detail: Awaited<ReturnType<typeof upsertMedia>> },
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activity_revisions" WHERE "activity_id" = ${activityId}::uuid AND "revision_number" = 1 FOR UPDATE`)
  const existingRevision = await tx.activityRevision.findUnique({ where: { activityId_revisionNumber: { activityId, revisionNumber: 1 } } })
  if (existingRevision) assertEqual('activity revision creator', existingRevision.createdByAccountId, accountId)
  const revision = await tx.activityRevision.upsert({
    where: { activityId_revisionNumber: { activityId, revisionNumber: 1 } },
    update: {
      title: 'QA 公开活动', coverAttachmentId: media.cover.attachment.id,
      detailAttachmentIds: [media.detail.attachment.id], publicSnapshot: activityPublicSnapshot(media),
    },
    create: {
      activityId,
      revisionNumber: 1,
      title: 'QA 公开活动',
      type: 'QA synthetic event',
      date: '2099-09-01',
      time: '19:00',
      location: 'QA 合成会场',
      summary: '合成活动摘要',
      content: '合成活动内容',
      agenda: ['19:00 QA 验证'],
      registrationEndAt: new Date('2099-12-31T23:59:59.000Z'),
      coverAttachmentId: media.cover.attachment.id,
      detailAttachmentIds: [media.detail.attachment.id],
      publicSnapshot: activityPublicSnapshot(media),
      createdByAccountId: accountId,
    },
  })
  await tx.activityPublishedMediaReference.createMany({
    data: [media.cover.asset.id, media.detail.asset.id].map((assetId) => ({ revisionId: revision.id, assetId })),
    skipDuplicates: true,
  })
  const activity = await tx.activity.findUniqueOrThrow({ where: { id: activityId } })
  assertPointerOwnership('activity working revision', activity.workingRevisionId, revision.id)
  assertPointerOwnership('activity published revision', activity.publishedRevisionId, revision.id)
  await tx.activity.update({ where: { id: activityId }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
  return revision
}

async function seedGalleryRevision(
  tx: Prisma.TransactionClient,
  galleryId: string,
  accountId: string,
  media: { cover: Awaited<ReturnType<typeof upsertMedia>>; detail: Awaited<ReturnType<typeof upsertMedia>> },
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "gallery_revisions" WHERE "gallery_id" = ${galleryId}::uuid AND "revision_number" = 1 FOR UPDATE`)
  const existingRevision = await tx.galleryRevision.findUnique({ where: { galleryId_revisionNumber: { galleryId, revisionNumber: 1 } } })
  if (existingRevision) assertEqual('gallery revision creator', existingRevision.createdByAccountId, accountId)
  const revision = await tx.galleryRevision.upsert({
    where: { galleryId_revisionNumber: { galleryId, revisionNumber: 1 } },
    update: {
      title: 'QA 公开图库', coverAttachmentId: media.cover.attachment.id,
      detailAttachmentIds: [media.detail.attachment.id], publicSnapshot: galleryPublicSnapshot(media),
    },
    create: {
      galleryId,
      revisionNumber: 1,
      title: 'QA 公开图库',
      category: 'event_documentary',
      year: '2026',
      description: '合成图库详情',
      team: 'QA 团队',
      coverAttachmentId: media.cover.attachment.id,
      detailAttachmentIds: [media.detail.attachment.id],
      publicSnapshot: galleryPublicSnapshot(media),
      createdByAccountId: accountId,
    },
  })
  await tx.galleryPublishedMediaReference.createMany({
    data: [media.cover.asset.id, media.detail.asset.id].map((assetId) => ({ revisionId: revision.id, assetId })),
    skipDuplicates: true,
  })
  const gallery = await tx.gallery.findUniqueOrThrow({ where: { id: galleryId } })
  assertPointerOwnership('gallery working revision', gallery.workingRevisionId, revision.id)
  assertPointerOwnership('gallery published revision', gallery.publishedRevisionId, revision.id)
  await tx.gallery.update({ where: { id: galleryId }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
  return revision
}

async function seedResourceVersions(
  tx: Prisma.TransactionClient,
  resources: Awaited<ReturnType<typeof seedResourceShells>>,
  accountId: string,
  attachmentId: string,
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "resource_versions" WHERE "resource_id" IN (${resources.public.id}::uuid, ${resources.member.id}::uuid) AND "revision_number" = 1 FOR UPDATE`)
  const [existingPublicVersion, existingMemberVersion] = await Promise.all([
    tx.resourceVersion.findUnique({ where: { resourceId_revisionNumber: { resourceId: resources.public.id, revisionNumber: 1 } } }),
    tx.resourceVersion.findUnique({ where: { resourceId_revisionNumber: { resourceId: resources.member.id, revisionNumber: 1 } } }),
  ])
  if (existingPublicVersion) {
    assertEqual('public resource version creator', existingPublicVersion.createdByAccountId, accountId)
    assertEqual('public resource version attachment', existingPublicVersion.attachmentId, null)
  }
  if (existingMemberVersion) {
    assertEqual('member resource version creator', existingMemberVersion.createdByAccountId, accountId)
    assertEqual('member resource version attachment', existingMemberVersion.attachmentId, attachmentId)
  }
  const publicVersion = await tx.resourceVersion.upsert({
    where: { resourceId_revisionNumber: { resourceId: resources.public.id, revisionNumber: 1 } },
    update: {
      content: 'QA public synthetic article', access: 'PUBLIC', availability: 'AVAILABLE', attachmentId: null,
      publicSnapshot: publicResourceSnapshot(),
    },
    create: {
      resourceId: resources.public.id, revisionNumber: 1, versionLabel: 'qa-public-v1',
      content: 'QA public synthetic article', access: 'PUBLIC', availability: 'AVAILABLE', attachmentId: null,
      publicSnapshot: publicResourceSnapshot(), createdByAccountId: accountId,
    },
  })
  const version = await tx.resourceVersion.upsert({
    where: { resourceId_revisionNumber: { resourceId: resources.member.id, revisionNumber: 1 } },
    update: { content: '', access: 'MEMBER', availability: 'AVAILABLE', attachmentId },
    create: {
      resourceId: resources.member.id,
      revisionNumber: 1,
      versionLabel: 'qa-v1',
      content: '',
      access: 'MEMBER',
      availability: 'AVAILABLE',
      attachmentId,
      publicSnapshot: { synthetic: true, access: 'MEMBER' },
      createdByAccountId: accountId,
    },
  })
  assertPointerOwnership('public resource working version', resources.public.workingVersionId, publicVersion.id)
  assertPointerOwnership('public resource published version', resources.public.publishedVersionId, publicVersion.id)
  assertPointerOwnership('member resource working version', resources.member.workingVersionId, version.id)
  assertPointerOwnership('member resource published version', resources.member.publishedVersionId, version.id)
  await tx.resource.update({ where: { id: resources.public.id }, data: { workingVersionId: publicVersion.id, publishedVersionId: publicVersion.id } })
  await tx.resource.update({ where: { id: resources.member.id }, data: { workingVersionId: version.id, publishedVersionId: version.id } })
  return { public: publicVersion, member: version }
}

function publicMediaAttachment(media: Awaited<ReturnType<typeof upsertMedia>>) {
  return {
    kind: media.attachment.kind === 'IMAGE' ? 'image' : 'video',
    role: media.attachment.role === 'COVER' ? 'cover' : 'detail',
    title: media.attachment.title,
    caption: media.attachment.caption,
    alt: media.attachment.alt,
    aspect: media.attachment.aspect.toLowerCase(),
    sortOrder: media.attachment.sortOrder,
    url: `/api/v1/public/media/${media.asset.publicToken}`,
    ...(media.asset.thumbnailObjectKey
      ? { thumbnailUrl: `/api/v1/public/media/${media.asset.publicToken}/thumbnail` }
      : {}),
  }
}

function projectPublicSnapshot(media: Awaited<ReturnType<typeof upsertMedia>>) {
  const members = [{ name: 'QA 公开核心成员' }]
  return {
    slug: 'qa-public-project', title: 'QA 公开项目', category: 'AI_APPLICATION', year: '2026',
    description: '合成项目详情', achievement: '用于 QA 路由与关系验证', projectStage: '已发布',
    challenge: '稳定覆盖公开读取', solution: '确定性 fixture graph', displayOrder: null,
    members, memberCount: members.length, cover: publicMediaAttachment(media), details: [],
  }
}

function activityPublicSnapshot(
  media: { cover: Awaited<ReturnType<typeof upsertMedia>>; detail: Awaited<ReturnType<typeof upsertMedia>> },
) {
  return {
    slug: 'qa-public-activity', title: 'QA 公开活动', type: 'QA synthetic event', date: '2099-09-01',
    time: '19:00', location: 'QA 合成会场', summary: '合成活动摘要', content: '合成活动内容',
    agenda: ['19:00 QA 验证'], registrationEndAt: '2099-12-31T23:59:59.000Z',
    cover: publicMediaAttachment(media.cover), details: [publicMediaAttachment(media.detail)],
  }
}

function galleryPublicSnapshot(
  media: { cover: Awaited<ReturnType<typeof upsertMedia>>; detail: Awaited<ReturnType<typeof upsertMedia>> },
) {
  return {
    slug: 'qa-public-gallery', title: 'QA 公开图库', category: 'event_documentary', year: '2026',
    description: '合成图库详情', cover: publicMediaAttachment(media.cover),
    details: [publicMediaAttachment(media.detail)],
  }
}

function publicResourceSnapshot() {
  return {
    slug: 'qa-public-resource', title: 'QA 公开资源', summary: '合成的公开文章资源',
    kind: 'article', format: 'web', versionLabel: 'qa-public-v1', access: 'public',
    content: 'QA public synthetic article',
  }
}

async function seedActivityRegistration(tx: Prisma.TransactionClient, activityId: string, accountId: string) {
  const activity = await tx.activity.findUnique({ where: { id: activityId }, select: { registrationTemplateRevisionId: true } })
  const template = activity?.registrationTemplateRevisionId
    ? activity.registrationTemplateRevisionId
    : (await tx.activityRegistrationTemplate.findUnique({ where: { key: 'global' }, select: { publishedRevisionId: true } }))?.publishedRevisionId
  if (!template) throw new Error('Global activity registration template is unavailable')
  const person = await tx.account.findUnique({ where: { id: accountId }, select: { person: { select: { name: true, studentId: true } } } })
  if (!person) throw new Error('Activity registration account is unavailable')
  if (!activity?.registrationTemplateRevisionId) await tx.activity.update({ where: { id: activityId }, data: { registrationTemplateRevisionId: template } })
  await tx.activityRegistration.upsert({
    where: { activityId_accountId: { activityId, accountId } },
    update: { status: 'REGISTERED', cancelledAt: null, templateRevisionId: template, memberNameSnapshot: person.person.name, studentIdSnapshot: person.person.studentId },
    create: { activityId, accountId, status: 'REGISTERED', templateRevisionId: template, memberNameSnapshot: person.person.name, studentIdSnapshot: person.person.studentId },
  })
}

async function seedHelp(tx: Prisma.TransactionClient, accountId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "help_documents" WHERE "slug" = 'qa-getting-started' FOR UPDATE`)
  const existingDocument = await tx.helpDocument.findUnique({ where: { slug: 'qa-getting-started' } })
  if (existingDocument) assertEqual('help document creator', existingDocument.createdByAccountId, accountId)
  const document = await tx.helpDocument.upsert({
    where: { slug: 'qa-getting-started' },
    update: { status: 'PUBLISHED', publishedAt: FIXED.published },
    create: {
      slug: 'qa-getting-started',
      status: 'PUBLISHED',
      createdByAccountId: accountId,
      publishedAt: FIXED.published,
    },
  })
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "help_revisions" WHERE "document_id" = ${document.id}::uuid AND "revision_number" = 1 FOR UPDATE`)
  const existingRevision = await tx.helpRevision.findUnique({
    where: { documentId_revisionNumber: { documentId: document.id, revisionNumber: 1 } },
  })
  if (existingRevision) assertEqual('help revision creator', existingRevision.createdByAccountId, accountId)
  const revision = await tx.helpRevision.upsert({
    where: { documentId_revisionNumber: { documentId: document.id, revisionNumber: 1 } },
    update: { title: 'QA 帮助', summary: '合成帮助摘要', body: 'QA synthetic help body.' },
    create: {
      documentId: document.id,
      revisionNumber: 1,
      title: 'QA 帮助',
      summary: '合成帮助摘要',
      body: 'QA synthetic help body.',
      createdByAccountId: accountId,
    },
  })
  if (existingDocument) {
    assertEqual('help working revision', document.workingRevisionId, revision.id)
    assertEqual('help published revision', document.publishedRevisionId, revision.id)
  }
  await tx.helpDocument.update({ where: { id: document.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
}

async function seedHonorsAndGrowth(
  tx: Prisma.TransactionClient,
  people: Awaited<ReturnType<typeof seedPeople>>,
  accounts: Awaited<ReturnType<typeof seedAccounts>>,
  centers: Awaited<ReturnType<typeof seedCenters>>,
) {
  await tx.honor.upsert({
    where: { publicId: 'qa-approved-honor' },
    update: { status: 'APPROVED', publicConsent: true, deletedAt: null },
    create: {
      publicId: 'qa-approved-honor',
      personId: people.core.id,
      centerId: centers.baize.id,
      title: 'QA 已批准荣誉',
      type: 'SYNTHETIC',
      description: '仅用于 hsd_test 验证。',
      awardedAt: new Date('2026-05-01T00:00:00.000Z'),
      awardedDatePrecision: 'MONTH',
      proofReference: 'qa-proof-reference',
      publicConsent: true,
      status: 'APPROVED',
      reviewedByAccountId: accounts.admin.id,
      reviewedAt: FIXED.published,
    },
  })
  await tx.honor.upsert({
    where: { publicId: 'qa-recycled-honor' },
    update: { deletedAt: FIXED.published, deletedByAccountId: accounts.admin.id },
    create: {
      publicId: 'qa-recycled-honor',
      personId: people.member.id,
      centerId: centers.planning.id,
      title: 'QA 回收站荣誉',
      type: 'SYNTHETIC',
      description: '仅用于软删除页面验证。',
      awardedAt: new Date('2025-01-01T00:00:00.000Z'),
      awardedDatePrecision: 'YEAR',
      proofReference: 'qa-recycle-proof-reference',
      publicConsent: false,
      status: 'APPROVED',
      reviewedByAccountId: accounts.admin.id,
      reviewedAt: FIXED.published,
      deletedAt: FIXED.published,
      deletedByAccountId: accounts.admin.id,
    },
  })
  await tx.growthRecord.upsert({
    where: { id: qaUuid('growth-record') },
    update: { reflection: 'QA synthetic growth reflection.' },
    create: {
      id: qaUuid('growth-record'),
      personId: people.member.id,
      title: 'QA 成长记录',
      category: 'SYNTHETIC',
      reflection: 'QA synthetic growth reflection.',
      occurredOn: new Date('2026-04-01T00:00:00.000Z'),
    },
  })
}

async function seedImportAndOutbox(
  tx: Prisma.TransactionClient,
  accountId: string,
  contentDocumentId: string,
  attachmentId: string,
) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_import_batches" WHERE "batch_key" = 'qa-media-import-v1' FOR UPDATE`)
  const expectedManifest = createHash('sha256').update('qa-media-import-v1').digest('hex')
  const existingBatch = await tx.mediaImportBatch.findUnique({ where: { batchKey: 'qa-media-import-v1' } })
  if (existingBatch) {
    assertEqual('media import batch creator', existingBatch.createdByAccountId, accountId)
    assertEqual('media import batch manifest', existingBatch.manifestSha256, expectedManifest)
  }
  const batch = await tx.mediaImportBatch.upsert({
    where: { batchKey: 'qa-media-import-v1' },
    update: { status: 'COMPLETED', itemCount: 1, completedCount: 1, failedCount: 0, completedAt: FIXED.published },
    create: {
      batchKey: 'qa-media-import-v1',
      manifestSha256: expectedManifest,
      status: 'COMPLETED',
      createdByAccountId: accountId,
      itemCount: 1,
      completedCount: 1,
      failedCount: 0,
      startedAt: FIXED.past,
      completedAt: FIXED.published,
    },
  })
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_import_items" WHERE "stable_key" = 'qa-media-import-item-v1' FOR UPDATE`)
  const existingItem = await tx.mediaImportItem.findUnique({ where: { stableKey: 'qa-media-import-item-v1' } })
  if (existingItem) {
    assertEqual('media import item batch', existingItem.batchId, batch.id)
    assertEqual('media import item attachment', existingItem.attachmentId, attachmentId)
  }
  await tx.mediaImportItem.upsert({
    where: { stableKey: 'qa-media-import-item-v1' },
    update: { status: 'PUBLISHED', attemptCount: 1 },
    create: {
      batchId: batch.id,
      stableKey: 'qa-media-import-item-v1',
      module: 'gallery',
      directory: 'qa-synthetic',
      role: 'cover',
      sourcePath: 'qa-synthetic/gallery-cover.png',
      sourceSha256: createHash('sha256').update('qa-gallery-cover').digest('hex'),
      contentStableKey: 'qa-public-gallery',
      attachmentId,
      status: 'PUBLISHED',
      attemptCount: 1,
    },
  })
  const event = await tx.outboxEvent.upsert({
    where: {
      sourceDomain_sourceId_eventType_sourceVersion: {
        sourceDomain: 'qa-content',
        sourceId: 'qa-home-news',
        eventType: 'qa.content.published',
        sourceVersion: 1,
      },
    },
    update: { payload: { synthetic: true, slug: 'qa-home-news' }, processedAt: FIXED.published, lastError: null },
    create: {
      sourceDomain: 'qa-content',
      sourceId: 'qa-home-news',
      eventType: 'qa.content.published',
      sourceVersion: 1,
      payload: { synthetic: true, slug: 'qa-home-news' },
      processedAt: FIXED.published,
      requestId: 'qa-outbox-request-v1',
    },
  })
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "automation_receipts" WHERE "event_id" = ${event.id}::uuid FOR UPDATE`)
  const existingReceipt = await tx.automationReceipt.findUnique({ where: { eventId: event.id } })
  if (existingReceipt) {
    assertEqual('automation receipt event', existingReceipt.eventId, event.id)
    assertEqual('automation receipt content document', existingReceipt.contentDocumentId, contentDocumentId)
  }
  await tx.automationReceipt.upsert({
    where: { eventId: event.id },
    update: { handler: 'qa-fixture-handler', outcome: 'CREATED', diagnostic: 'synthetic' },
    create: {
      eventId: event.id,
      handler: 'qa-fixture-handler',
      outcome: 'CREATED',
      contentDocumentId,
      diagnostic: 'synthetic',
      processedAt: FIXED.published,
    },
  })
}

async function seedPortal(
  tx: Prisma.TransactionClient,
  accountId: string,
  sources: {
    flashId: string
    newsId: string
    projectId: string
    activityId: string
    galleryId: string
    resourceId: string
    mediaAssetId: string
  },
) {
  const entries = [
    ['FLASH', 'FLASH', sources.flashId],
    ['NEWS', 'ARTICLE', sources.newsId],
    ['PROJECTS', 'PROJECT', sources.projectId],
    ['ACTIVITIES', 'ACTIVITY', sources.activityId],
    ['GALLERY', 'GALLERY', sources.galleryId],
    ['RESOURCES', 'RESOURCE', sources.resourceId],
  ] as const
  await tx.$queryRaw(Prisma.sql`SELECT "key" FROM "portal_configuration_documents" WHERE "key" = 'global' FOR UPDATE`)
  const existingDocument = await tx.portalConfigurationDocument.findUnique({
    where: { key: 'global' },
    include: {
      workingRevision: { include: { entries: true, publishedMediaReferences: true } },
      revisions: { include: { entries: true, publishedMediaReferences: true } },
    },
  })
  const existingPublication = await tx.portalPublication.findUnique({
    where: { key: 'global' },
    include: { revision: { include: { entries: true } } },
  })

  if (existingDocument) {
    if (!existingDocument.workingRevision || !existingPublication) throw portalOwnershipConflict()
    if (existingDocument.revisions.some((revision) => revision.createdByAccountId !== accountId)
      || !(await Promise.all(existingDocument.revisions.map((revision) =>
        portalEntriesAreQaOwned(tx, revision.entries)))).every(Boolean)
      || existingDocument.workingRevision.createdByAccountId !== accountId
      || existingPublication.revision.createdByAccountId !== accountId
      || existingPublication.publishedByAccountId !== accountId
      || !await portalEntriesAreQaOwned(tx, existingDocument.workingRevision.entries)
      || !await portalEntriesAreQaOwned(tx, existingPublication.revision.entries)) {
      throw portalOwnershipConflict()
    }
  } else if (existingPublication) {
    throw portalOwnershipConflict()
  }

  const document = existingDocument ?? await tx.portalConfigurationDocument.create({ data: { key: 'global' } })
  if (existingDocument && existingPublication
    && existingPublication.revisionId === existingDocument.workingRevision!.id
    && portalEntriesMatch(existingDocument.workingRevision!.entries, entries)
    && sameJson(existingDocument.workingRevision!.visuals, { synthetic: true })
    && sameJson(existingDocument.workingRevision!.publishedVisuals, { synthetic: true })
    && existingDocument.workingRevision!.publishedMediaReferences.length === 1
    && existingDocument.workingRevision!.publishedMediaReferences[0].assetId === sources.mediaAssetId) {
    return
  }
  const latestRevision = await tx.portalConfigurationRevision.findFirst({
    where: { documentId: document.key },
    orderBy: { revisionNumber: 'desc' },
    select: { revisionNumber: true },
  })
  const revision = await tx.portalConfigurationRevision.create({
    data: {
      documentId: document.key,
      revisionNumber: (latestRevision?.revisionNumber ?? 0) + 1,
      createdByAccountId: accountId,
      visuals: { synthetic: true },
      publishedVisuals: { synthetic: true },
      entries: {
        create: entries.map(([slot, entityType, sourceId]) => ({ slot, position: 1, entityType, sourceId })),
      },
    },
  })
  if (existingPublication) {
    await tx.portalPublication.update({
      where: { key: 'global' },
      data: {
        revisionId: revision.id, publishedByAccountId: accountId, publishedAt: FIXED.published,
        version: { increment: 1 },
      },
    })
    const claimed = await tx.portalConfigurationDocument.updateMany({
      where: {
        key: document.key,
        version: document.version,
        workingRevisionId: existingDocument!.workingRevisionId,
      },
      data: { workingRevisionId: revision.id, version: { increment: 1 } },
    })
    if (claimed.count !== 1) throw new Error('PORTAL_CONTENT_VERSION_CONFLICT')
  } else {
    await tx.portalConfigurationDocument.update({
      where: { key: document.key },
      data: { workingRevisionId: revision.id },
    })
    await tx.portalPublication.create({
      data: { key: 'global', revisionId: revision.id, publishedByAccountId: accountId, publishedAt: FIXED.published },
    })
  }
  await tx.portalPublishedMediaReference.create({
    data: { revisionId: revision.id, assetId: sources.mediaAssetId },
  })
}

async function portalEntriesAreQaOwned(
  tx: Prisma.TransactionClient,
  entries: Array<{ entityType: string; sourceId: string }>,
): Promise<boolean> {
  if (entries.length === 0) return false
  for (const entry of entries) {
    if (entry.entityType === 'FLASH' || entry.entityType === 'ARTICLE' || entry.entityType === 'NOTICE') {
      const content = await tx.contentDocument.findUnique({ where: { id: entry.sourceId }, select: { slug: true } })
      if (!content?.slug.startsWith('qa-')) return false
    } else if (!entry.sourceId.startsWith('qa-')) {
      return false
    }
  }
  return true
}

function portalOwnershipConflict(): Error {
  return new Error('QA portal ownership conflict; refusing to modify the global configuration')
}

function portalEntriesMatch(
  actual: Array<{ slot: string; position: number; entityType: string; sourceId: string }>,
  expected: ReadonlyArray<readonly [string, string, string]>,
): boolean {
  if (actual.length !== expected.length) return false
  const key = (slot: string, position: number, entityType: string, sourceId: string) =>
    `${slot}:${position}:${entityType}:${sourceId}`
  const actualKeys = new Set(actual.map((entry) => key(entry.slot, entry.position, entry.entityType, entry.sourceId)))
  return expected.every(([slot, entityType, sourceId]) => actualKeys.has(key(slot, 1, entityType, sourceId)))
}

function sameJson(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected)
}

async function seedProjectPosition(tx: Prisma.TransactionClient, personId: string, projectId: string, accountId: string) {
  await upsertPosition(tx, 'qa-project-lead', {
    personId,
    type: 'PROJECT_LEAD',
    centerId: null,
    projectId,
    appointedByAccountId: accountId,
  })
}

async function upsertPosition(
  tx: Prisma.TransactionClient,
  key: string,
  data: {
    personId: string
    type: 'ALLIANCE_OWNER' | 'CENTER_MINISTER' | 'PROJECT_LEAD'
    centerId: string | null
    projectId: string | null
    appointedByAccountId: string
  },
) {
  const id = qaUuid(`organization-position-${key}`)
  const existing = await tx.organizationPosition.findUnique({ where: { id } })
  if (existing) {
    assertEqual(`position ${key} person`, existing.personId, data.personId)
    assertEqual(`position ${key} center`, existing.centerId, data.centerId)
    assertEqual(`position ${key} project`, existing.projectId, data.projectId)
  }
  return tx.organizationPosition.upsert({
    where: { id },
    update: { reason: 'QA synthetic position', revokedAt: null, revokedByAccountId: null },
    create: { id, ...data, reason: 'QA synthetic position', appointedAt: FIXED.past },
  })
}

function centerSnapshot(center: { id: string; slug: string; name: string }) {
  return { id: center.id, slug: center.slug, name: center.name, synthetic: true }
}

function qaUuid(key: string): string {
  const hex = createHash('sha256').update(`hsd-qa-seed-v1:${key}`).digest('hex').slice(0, 32).split('')
  hex[12] = '4'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`
}

function assertEqual(label: string, actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(`QA relationship conflict for ${label}; refusing to modify the existing record`)
  }
}

function assertDateEqual(label: string, actual: Date, expected: Date): void {
  assertEqual(label, actual.getTime(), expected.getTime())
}

function assertPointerOwnership(label: string, actual: string | null, expected: string): void {
  if (actual !== null) assertEqual(label, actual, expected)
}

export type QaSeedPrismaClient = PrismaClient
