import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Prisma, PrismaClient } from '@prisma/client'

type Manifest = {
  repairs: Array<{ personId: string; name: string; className: string }>
  identifierCorrections: Array<{ personId: string; name: string; className: string }>
  auditMappings?: Array<{ personId: string; name: string; className: string }>
}

const prisma = new PrismaClient()
const replacement = '\uFFFD'

function transform(value: Prisma.JsonValue, name: string, className: string): Prisma.JsonValue {
  if (Array.isArray(value)) return value.map((item) => transform(item, name, className))
  if (value && typeof value === 'object') {
    const next: Record<string, Prisma.JsonValue> = {}
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'name' || key === 'className') && typeof item === 'string' && item.includes(replacement)) {
        next[key] = key === 'name' ? name : className
      } else {
        next[key] = transform(item as Prisma.JsonValue, name, className)
      }
    }
    return next
  }
  return value
}

const hasReplacement = (value: Prisma.JsonValue | null): value is Prisma.JsonValue => value !== null && JSON.stringify(value).includes(replacement)

async function main() {
  const manifestPath = process.argv[process.argv.indexOf('--manifest') + 1]
  if (!manifestPath) throw new Error('MANIFEST_REQUIRED')
  const manifest = JSON.parse(await readFile(resolve(manifestPath), 'utf8')) as Manifest
  const mapping = new Map([...manifest.repairs, ...manifest.identifierCorrections, ...(manifest.auditMappings ?? [])].map((row) => [row.personId, row]))
  const applications = await prisma.recruitmentApplication.findMany({ select: { id: true, personId: true } })
  const applicationPerson = new Map(applications.map((row) => [row.id, row.personId]))
  const events = await prisma.auditEvent.findMany({ select: { id: true, targetType: true, targetId: true, before: true, after: true } })
  let repaired = 0
  for (const event of events) {
    const personId = event.targetType === 'person' ? event.targetId : applicationPerson.get(event.targetId)
    const source = personId ? mapping.get(personId) : undefined
    if (!source || (!hasReplacement(event.before) && !hasReplacement(event.after))) continue
    const before = hasReplacement(event.before) ? transform(event.before, source.name, source.className) : event.before
    const after = hasReplacement(event.after) ? transform(event.after, source.name, source.className) : event.after
    await prisma.auditEvent.update({ where: { id: event.id }, data: { before: before as Prisma.InputJsonValue, after: after as Prisma.InputJsonValue } })
    repaired += 1
  }
  console.log(JSON.stringify({ scanned: events.length, repaired }, null, 2))
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Audit snapshot repair failed'); process.exitCode = 1 }).finally(() => prisma.$disconnect())
