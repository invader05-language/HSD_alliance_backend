import ts from 'typescript'
import type { PrismaClient } from '@prisma/client'

export type QaCoverageMode = 'fixture' | 'behavior'

export interface QaCoverageEntry {
  mode: QaCoverageMode
  evidence: string
  probe: { kind: QaCoverageMode; key: string }
}

const fixture = (key: string, evidence: string): QaCoverageEntry =>
  ({ mode: 'fixture', evidence, probe: { kind: 'fixture', key: `fixture:${key}` } })
const behavior = (key: string, evidence: string): QaCoverageEntry =>
  ({ mode: 'behavior', evidence, probe: { kind: 'behavior', key: `behavior:${key}` } })

export const QA_COVERAGE_MANIFEST = {
  PrismaModule: behavior('qa-seed-guards', 'database-name, migration, transaction, and idempotency guards'),
  AuthModule: fixture('account-qa-owner', 'QA owner, administrator, scoped administrator, and member accounts'),
  AuditAdminModule: fixture('audit-qa-fixture-v1', 'synthetic QA audit event for the owner-only safe audit read'),
  MembersModule: fixture('person-qa-owner-0001', 'formal, preparatory, public, core, and recruitment member profiles'),
  AdminAccessModule: fixture('account-qa-center-admin', 'global and center-scoped administrator relationships'),
  OrganizationPositionModule: fixture('position-qa-alliance-owner', 'alliance owner, center minister, and project lead positions'),
  HomepageModule: fixture('portal-global', 'published flash, news, projects, activities, gallery, and resources'),
  RecruitmentModule: fixture('batch-qa-open-recruitment', 'open and overridden batches, centers, owners, applications, and preferences'),
  AssessmentsModule: fixture('assessment-qa-open-recruitment', 'assessment batch, round results, adjustment, admission, and rejection'),
  CentersModule: fixture('center-qa-baize-development', 'four isolated QA centers, memberships, and leadership'),
  ImportsModule: fixture('import-qa-media-import-v1', 'completed QA media import batch and item'),
  ContentModule: fixture('content-qa-home-news', 'published flash and article documents with revisions'),
  PortalModule: fixture('portal-publication-global', 'QA portal configuration revision, slots, and publication'),
  DashboardModule: fixture('dashboard-qa-published-data', 'published and operational data used by dashboard aggregates'),
  OutboxModule: fixture('outbox-qa-home-news', 'processed QA outbox event and automation receipt'),
  MediaModule: fixture('media-project-image', 'ready image/video assets, attachments, and publication references'),
  UploadsModule: fixture('upload-project-image', 'completed synthetic QA upload metadata without binary objects'),
  ProjectsModule: fixture('project-qa-public-project', 'published QA project, revision, members, lead, and media reference'),
  ActivitiesModule: fixture('activity-qa-public-activity', 'published QA activity, revision, media, and registration window'),
  RegistrationsModule: fixture('registration-qa-public-activity', 'QA member registration for the published activity'),
  GalleriesModule: fixture('gallery-qa-public-gallery', 'published QA gallery revision and media reference'),
  ResourcesModule: fixture('resource-qa-public-resource', 'public article plus member resource with restricted attachment'),
  HonorsModule: fixture('honor-qa-public-honor', 'approved public QA honor'),
  GrowthModule: fixture('growth-qa-member', 'QA member growth record'),
  HelpModule: fixture('help-qa-getting-started', 'published QA help document and revision'),
  PublicTimelineModule: behavior('public-timeline', 'mixed activity, news, and notice records are available to the public timeline projection'),
  NotificationsModule: behavior('notifications', 'member notification persistence and unread/read state are available to authenticated members'),
  PasswordRecoveryModule: behavior('password-recovery-schema', 'password recovery request and rate-limit tables are available for the public and owner workflows'),
  HealthModule: behavior('application-health', 'verified by application health tests; no meaningless row is seeded'),
} as const satisfies Record<string, QaCoverageEntry>

export const QA_BEHAVIOR_BOUNDARIES = {
  storage: behavior('object-storage-boundary', 'ready metadata and authorization relations are seeded; bucket objects and routes are verified at deployment'),
} as const satisfies Record<string, QaCoverageEntry>

export interface QaCoverageProbeResult {
  key: string
  kind: QaCoverageMode
  passed: boolean
  evidence: string
}

export async function executeQaCoverageProbes(prisma: PrismaClient): Promise<QaCoverageProbeResult[]> {
  const probes = [...Object.values(QA_COVERAGE_MANIFEST), ...Object.values(QA_BEHAVIOR_BOUNDARIES)]
  return Promise.all(probes.map(async (entry) => {
    const observed = await executeProbe(prisma, entry.probe.key)
    return {
      key: entry.probe.key,
      kind: entry.probe.kind,
      passed: observed.passed,
      evidence: `${entry.evidence}; observed=${observed.evidence}`,
    }
  }))
}

async function executeProbe(
  prisma: PrismaClient,
  key: string,
): Promise<{ passed: boolean; evidence: string }> {
  const exists = async (operation: Promise<unknown | null>, label: string) => {
    const row = await operation
    return { passed: row !== null, evidence: `${label}:${row === null ? 'missing' : 'present'}` }
  }
  switch (key) {
    case 'behavior:qa-seed-guards': {
      const rows = await prisma.$queryRawUnsafe<Array<{ database: string; migrationCount: bigint }>>(`
        SELECT current_database() AS database,
          (SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS "migrationCount"
      `)
      const row = rows[0]
      return {
        passed: row?.database === 'hsd_test' && Number(row.migrationCount) > 0,
        evidence: `database=${row?.database ?? 'missing'},migrations=${row ? String(row.migrationCount) : '0'}`,
      }
    }
    case 'behavior:password-recovery-schema': {
      const rows = await prisma.$queryRawUnsafe<Array<{ requests: string; limits: string }>>(`
        SELECT to_regclass('public.password_recovery_requests')::text AS requests,
          to_regclass('public.password_recovery_rate_limits')::text AS limits
      `)
      const row = rows[0]
      return {
        passed: Boolean(row?.requests && row?.limits),
        evidence: `requests=${row?.requests ?? 'missing'},limits=${row?.limits ?? 'missing'}`,
      }
    }
    case 'fixture:account-qa-owner':
      return exists(prisma.account.findFirst({ where: { username: 'qa-owner', adminLevel: 'OWNER', status: 'ENABLED' }, select: { id: true } }), 'owner-account')
    case 'fixture:audit-qa-fixture-v1':
      return exists(prisma.auditEvent.findFirst({ where: { action: 'qa.fixture.seeded', targetType: 'qa_fixture', targetId: 'qa-fixture-v1' }, select: { id: true } }), 'safe-audit-event')
    case 'fixture:person-qa-owner-0001':
      return exists(prisma.person.findFirst({ where: { studentId: 'qa-owner-0001', status: 'FORMAL_MEMBER' }, select: { id: true } }), 'owner-person')
    case 'fixture:account-qa-center-admin':
      return exists(prisma.account.findFirst({ where: { username: 'qa-center-admin', adminLevel: 'ADMIN', adminCenter: { is: { slug: 'qa-baize-development' } } }, select: { id: true } }), 'scoped-admin')
    case 'fixture:position-qa-alliance-owner':
      return exists(prisma.organizationPosition.findFirst({ where: { type: 'ALLIANCE_OWNER', person: { studentId: 'qa-owner-0001' }, revokedAt: null }, select: { id: true } }), 'alliance-owner-position')
    case 'fixture:portal-global':
      return exists(prisma.portalPublication.findFirst({ where: { key: 'global', revision: { entries: { some: {} } } }, select: { key: true } }), 'homepage-portal')
    case 'fixture:batch-qa-open-recruitment':
      return exists(prisma.recruitmentBatch.findFirst({ where: { name: 'qa-open-recruitment', lifecycleStatus: 'PUBLISHED', manualOverride: 'FORCE_OPEN' }, select: { id: true } }), 'open-recruitment')
    case 'fixture:assessment-qa-open-recruitment':
      return exists(prisma.recruitmentAssessmentBatch.findFirst({ where: { batch: { name: 'qa-open-recruitment' }, status: 'PUBLISHED' }, select: { batchId: true } }), 'published-assessment')
    case 'fixture:center-qa-baize-development':
      return exists(prisma.center.findFirst({ where: { slug: 'qa-baize-development', active: true }, select: { id: true } }), 'baize-center')
    case 'fixture:import-qa-media-import-v1':
      return exists(prisma.mediaImportBatch.findFirst({ where: { batchKey: 'qa-media-import-v1', status: 'COMPLETED', items: { some: { stableKey: 'qa-media-import-item-v1' } } }, select: { id: true } }), 'media-import')
    case 'fixture:content-qa-home-news':
      return exists(prisma.contentDocument.findFirst({ where: { slug: 'qa-home-news', status: 'PUBLISHED', publishedRevisionId: { not: null } }, select: { id: true } }), 'published-news')
    case 'fixture:portal-publication-global':
      return exists(prisma.portalConfigurationDocument.findFirst({ where: { key: 'global', workingRevisionId: { not: null } }, select: { key: true } }), 'portal-document')
    case 'fixture:dashboard-qa-published-data': {
      const [content, project, activity] = await Promise.all([
        prisma.contentDocument.count({ where: { slug: { startsWith: 'qa-' }, status: 'PUBLISHED' } }),
        prisma.project.count({ where: { slug: { startsWith: 'qa-' }, status: 'PUBLISHED' } }),
        prisma.activity.count({ where: { slug: { startsWith: 'qa-' }, status: 'PUBLISHED' } }),
      ])
      return { passed: content >= 2 && project >= 1 && activity >= 1, evidence: `content=${content},projects=${project},activities=${activity}` }
    }
    case 'fixture:outbox-qa-home-news':
      return exists(prisma.outboxEvent.findFirst({ where: { sourceDomain: 'qa-content', sourceId: 'qa-home-news', automationReceipt: { isNot: null } }, select: { id: true } }), 'processed-outbox')
    case 'fixture:media-project-image':
      return exists(prisma.mediaAsset.findFirst({ where: { objectKey: 'qa-seed/project-image.bin', status: 'READY', attachments: { some: { ownerType: 'PROJECT', role: 'COVER' } } }, select: { id: true } }), 'project-media')
    case 'fixture:upload-project-image':
      return exists(prisma.upload.findFirst({ where: { objectKey: 'qa-seed/project-image.bin', status: 'READY' }, select: { id: true } }), 'project-upload')
    case 'fixture:project-qa-public-project':
      return exists(prisma.project.findFirst({ where: { slug: 'qa-public-project', status: 'PUBLISHED', publishedRevisionId: { not: null } }, select: { id: true } }), 'public-project')
    case 'fixture:activity-qa-public-activity':
      return exists(prisma.activity.findFirst({ where: { slug: 'qa-public-activity', status: 'PUBLISHED', registrationOpen: true }, select: { id: true } }), 'public-activity')
    case 'fixture:registration-qa-public-activity':
      return exists(prisma.activityRegistration.findFirst({ where: { activity: { slug: 'qa-public-activity' }, account: { username: 'qa-member' }, status: 'REGISTERED' }, select: { id: true } }), 'activity-registration')
    case 'fixture:gallery-qa-public-gallery':
      return exists(prisma.gallery.findFirst({ where: { slug: 'qa-public-gallery', status: 'PUBLISHED', publishedRevisionId: { not: null } }, select: { id: true } }), 'public-gallery')
    case 'fixture:resource-qa-public-resource':
      return exists(prisma.resource.findFirst({ where: { slug: 'qa-public-resource', status: 'PUBLISHED', publishedVersion: { is: { access: 'PUBLIC', availability: 'AVAILABLE' } } }, select: { id: true } }), 'public-resource')
    case 'fixture:honor-qa-public-honor':
      return exists(prisma.honor.findFirst({ where: { publicId: 'qa-approved-honor', status: 'APPROVED', publicConsent: true, deletedAt: null }, select: { id: true } }), 'approved-honor')
    case 'fixture:growth-qa-member':
      return exists(prisma.growthRecord.findFirst({ where: { person: { studentId: 'qa-member-0001' }, category: 'SYNTHETIC' }, select: { id: true } }), 'growth-record')
    case 'fixture:help-qa-getting-started':
      return exists(prisma.helpDocument.findFirst({ where: { slug: 'qa-getting-started', status: 'PUBLISHED', publishedRevisionId: { not: null } }, select: { id: true } }), 'published-help')
    case 'behavior:application-health': {
      const rows = await prisma.$queryRawUnsafe<Array<{ healthy: number }>>('SELECT 1 AS healthy')
      return { passed: rows[0]?.healthy === 1, evidence: `database-probe=${rows[0]?.healthy ?? 0}` }
    }
    case 'behavior:public-timeline': {
      const [content, activities] = await Promise.all([
        prisma.contentDocument.count({ where: { kind: { in: ['ARTICLE', 'NOTICE'] }, status: 'PUBLISHED', publishedRevisionId: { not: null } } }),
        prisma.activity.count({ where: { status: 'PUBLISHED', publishedRevisionId: { not: null } } }),
      ])
      return { passed: content >= 1 && activities >= 1, evidence: `public-content=${content},public-activities=${activities}` }
    }
    case 'behavior:notifications': {
      const rows = await prisma.$queryRawUnsafe<Array<{ tableName: string | null }>>(
        `SELECT to_regclass('member_notifications')::text AS "tableName"`,
      )
      return { passed: rows[0]?.tableName === 'member_notifications', evidence: `table=${rows[0]?.tableName ?? 'missing'}` }
    }
    case 'behavior:object-storage-boundary': {
      const count = await prisma.mediaAsset.count({ where: { objectKey: { startsWith: 'qa-seed/' }, safeObjectKey: { startsWith: 'qa-seed/safe/' }, status: 'READY' } })
      return { passed: count >= 7, evidence: `ready-safe-assets=${count}` }
    }
    default:
      return { passed: false, evidence: 'unregistered-probe' }
  }
}

export function appLocalModuleNames(appModuleSource: string): string[] {
  const sourceFile = ts.createSourceFile('app.module.ts', appModuleSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const localBindings = new Map<string, string>()
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || !/^\.\.?\//.test(statement.moduleSpecifier.text)) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements) {
      localBindings.set(element.name.text, element.propertyName?.text ?? element.name.text)
    }
  }

  const result: string[] = []
  const seen = new Set<string>()
  const recordBinding = (expression: ts.Expression): void => {
    let identifier: ts.Identifier | undefined
    if (ts.isIdentifier(expression)) identifier = expression
    else if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)) {
      identifier = ts.isIdentifier(expression.expression.expression) ? expression.expression.expression : undefined
    }
    if (!identifier) return
    const importedName = localBindings.get(identifier.text)
    if (importedName?.endsWith('Module') && !seen.has(importedName)) {
      seen.add(importedName)
      result.push(importedName)
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isDecorator(node)
      && ts.isCallExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === 'Module') {
      const metadata = node.expression.arguments[0]
      if (metadata && ts.isObjectLiteralExpression(metadata)) {
        const imports = metadata.properties.find((property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property)
          && ((ts.isIdentifier(property.name) && property.name.text === 'imports')
            || (ts.isStringLiteral(property.name) && property.name.text === 'imports')),
        )
        if (imports && ts.isArrayLiteralExpression(imports.initializer)) {
          imports.initializer.elements.forEach((element) => recordBinding(element as ts.Expression))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return result
}

export function assertQaCoverageMatchesAppModule(appModuleSource: string): void {
  const applicationModules = new Set(appLocalModuleNames(appModuleSource))
  const manifestModules = new Set(Object.keys(QA_COVERAGE_MANIFEST))
  const missing = [...applicationModules].filter((moduleName) => !manifestModules.has(moduleName))
  const stale = [...manifestModules].filter((moduleName) => !applicationModules.has(moduleName))
  if (missing.length > 0 || stale.length > 0) {
    throw new Error([
      missing.length > 0 ? `Missing QA coverage: ${missing.join(', ')}` : undefined,
      stale.length > 0 ? `Stale QA coverage: ${stale.join(', ')}` : undefined,
    ].filter(Boolean).join('; '))
  }
}
