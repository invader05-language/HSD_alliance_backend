export type QaCoverageMode = 'fixture' | 'behavior'

export interface QaCoverageEntry {
  mode: QaCoverageMode
  evidence: string
}

export const QA_COVERAGE_MANIFEST = {
  PrismaModule: { mode: 'behavior', evidence: 'database-name, migration, transaction, and idempotency guards' },
  AuthModule: { mode: 'fixture', evidence: 'QA owner, administrator, scoped administrator, and member accounts' },
  MembersModule: { mode: 'fixture', evidence: 'formal, preparatory, public, core, and recruitment member profiles' },
  AdminAccessModule: { mode: 'fixture', evidence: 'global and center-scoped administrator relationships' },
  OrganizationPositionModule: { mode: 'fixture', evidence: 'alliance owner, center minister, and project lead positions' },
  HomepageModule: { mode: 'fixture', evidence: 'published flash, news, projects, activities, gallery, and resources' },
  RecruitmentModule: { mode: 'fixture', evidence: 'open and overridden batches, centers, owners, applications, and preferences' },
  AssessmentsModule: { mode: 'fixture', evidence: 'assessment batch, round results, adjustment, admission, and rejection' },
  CentersModule: { mode: 'fixture', evidence: 'four isolated QA centers, memberships, and leadership' },
  ImportsModule: { mode: 'fixture', evidence: 'completed QA media import batch and item' },
  ContentModule: { mode: 'fixture', evidence: 'published flash and article documents with revisions' },
  PortalModule: { mode: 'fixture', evidence: 'QA portal configuration revision, slots, and publication' },
  DashboardModule: { mode: 'fixture', evidence: 'published and operational data used by dashboard aggregates' },
  OutboxModule: { mode: 'fixture', evidence: 'processed QA outbox event and automation receipt' },
  MediaModule: { mode: 'fixture', evidence: 'ready image/video assets, attachments, and publication references' },
  UploadsModule: { mode: 'fixture', evidence: 'completed synthetic QA upload metadata without binary objects' },
  ProjectsModule: { mode: 'fixture', evidence: 'published QA project, revision, members, lead, and media reference' },
  ActivitiesModule: { mode: 'fixture', evidence: 'published QA activity, revision, media, and registration window' },
  RegistrationsModule: { mode: 'fixture', evidence: 'QA member registration for the published activity' },
  GalleriesModule: { mode: 'fixture', evidence: 'published QA gallery revision and media reference' },
  ResourcesModule: { mode: 'fixture', evidence: 'published member resource with restricted attachment' },
  HonorsModule: { mode: 'fixture', evidence: 'approved public QA honor' },
  GrowthModule: { mode: 'fixture', evidence: 'QA member growth record' },
  HelpModule: { mode: 'fixture', evidence: 'published QA help document and revision' },
  RecycleModule: { mode: 'fixture', evidence: 'soft-deleted QA honor owned by the seed' },
  HealthModule: { mode: 'behavior', evidence: 'verified by application health tests; no meaningless row is seeded' },
} as const satisfies Record<string, QaCoverageEntry>

export const QA_BEHAVIOR_BOUNDARIES = {
  storage: {
    mode: 'behavior',
    evidence: 'ready metadata and authorization relations are seeded; bucket objects and routes are verified at deployment',
  },
} as const satisfies Record<string, QaCoverageEntry>

export function appLocalModuleNames(appModuleSource: string): string[] {
  return [...appModuleSource.matchAll(/import\s+\{\s*([A-Za-z][A-Za-z0-9]*Module)\s*\}\s+from\s+['"]\.\//g)]
    .map((match) => match[1])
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
