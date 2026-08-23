import ts from 'typescript'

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
  RecycleModule: fixture('recycle-qa-deleted-honor', 'soft-deleted QA honor owned by the seed'),
  HealthModule: behavior('application-health', 'verified by application health tests; no meaningless row is seeded'),
} as const satisfies Record<string, QaCoverageEntry>

export const QA_BEHAVIOR_BOUNDARIES = {
  storage: behavior('object-storage-boundary', 'ready metadata and authorization relations are seeded; bucket objects and routes are verified at deployment'),
} as const satisfies Record<string, QaCoverageEntry>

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
