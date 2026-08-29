import { PrismaClient } from '@prisma/client'

export type ComparableContent = {
  slug: string
  kind: string
  status: string
  title: string
  summary: string | null
  publishedAt: string | null
  mediaReferenceIds: string[]
}

export type ContentDiff = ComparableContent & {
  classification: 'TEST_ONLY' | 'MISSING_IN_PRODUCTION' | 'MISSING_IN_TEST' | 'CONTENT_MISMATCH'
  changedFields?: string[]
}

const isQaContent = (item: ComparableContent) => (
  item.slug.startsWith('qa-')
  || item.slug.startsWith('recruitment-')
  || /测试|QA/i.test(item.title)
)

export function classifyContentDiff(testItems: ComparableContent[], productionItems: ComparableContent[]): ContentDiff[] {
  const testByKey = new Map(testItems.map((item) => [`${item.kind}:${item.slug}`, item]))
  const productionByKey = new Map(productionItems.map((item) => [`${item.kind}:${item.slug}`, item]))
  const keys = new Set([...testByKey.keys(), ...productionByKey.keys()])
  return [...keys].sort().flatMap((key) => {
    const test = testByKey.get(key)
    const production = productionByKey.get(key)
    if (!test && production) return [{ ...production, classification: 'MISSING_IN_TEST' as const }]
    if (test && !production) return [{ ...test, classification: isQaContent(test) ? 'TEST_ONLY' as const : 'MISSING_IN_PRODUCTION' as const }]
    if (!test || !production) return []
    const changedFields = (['status', 'title', 'summary', 'publishedAt'] as const).filter((field) => test[field] !== production[field])
    if (test.mediaReferenceIds.join(',') !== production.mediaReferenceIds.join(',')) changedFields.push('media-reference')
    return changedFields.length ? [{ ...test, classification: 'CONTENT_MISMATCH' as const, changedFields }] : []
  })
}

async function readItems(prisma: PrismaClient): Promise<ComparableContent[]> {
  const rows = await prisma.contentDocument.findMany({
    include: {
      workingRevision: { select: { title: true, summary: true } },
      publishedRevision: { select: { publishedMediaReferences: { select: { assetId: true } } } },
    },
    orderBy: [{ kind: 'asc' }, { slug: 'asc' }],
  })
  return rows.map((row) => ({
    slug: row.slug,
    kind: row.kind,
    status: row.status,
    title: row.workingRevision?.title ?? '',
    summary: row.workingRevision?.summary ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    mediaReferenceIds: row.publishedRevision?.publishedMediaReferences.map(({ assetId }) => assetId).sort() ?? [],
  }))
}

async function main() {
  const testUrl = process.env.CONTENT_TEST_DATABASE_URL
  const productionUrl = process.env.CONTENT_PRODUCTION_DATABASE_URL
  if (!testUrl || !productionUrl) throw new Error('CONTENT_TEST_DATABASE_URL and CONTENT_PRODUCTION_DATABASE_URL are required')
  const testPrisma = new PrismaClient({ datasources: { db: { url: testUrl } } })
  const productionPrisma = new PrismaClient({ datasources: { db: { url: productionUrl } } })
  try {
    const diff = classifyContentDiff(await readItems(testPrisma), await readItems(productionPrisma))
    console.log(JSON.stringify({ generatedAt: new Date().toISOString(), counts: { test: (await readItems(testPrisma)).length, production: (await readItems(productionPrisma)).length }, diff }, null, 2))
  } finally {
    await Promise.all([testPrisma.$disconnect(), productionPrisma.$disconnect()])
  }
}

if (process.argv[1]?.endsWith('compare-environment-content.ts')) main().catch((error) => { console.error(error); process.exitCode = 1 })
