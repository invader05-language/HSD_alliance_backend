import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PrismaClient } from '@prisma/client'

type ContactEntry = {
  personId: string
  name: string
  centerSlug: string
  contact: string
}

type Manifest = {
  version: 1
  targetDatabases: string[]
  contacts: ContactEntry[]
}

const PHONE_PATTERN = /^1[3-9]\d{9}$/
const prisma = new PrismaClient()

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function requiredArgument(name: string): string {
  const value = argument(name)
  if (!value) throw new Error(`Missing required argument ${name}`)
  return value
}

function masked(contact: string): string {
  return `${contact.slice(0, 3)} **** ${contact.slice(-4)}`
}

function databaseName(): string {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required')
  const pathname = new URL(url).pathname.replace(/^\//, '')
  if (!pathname || pathname.includes('/')) throw new Error('DATABASE_URL must target a named database')
  return pathname
}

function parseManifest(value: unknown): Manifest {
  if (!value || typeof value !== 'object') throw new Error('Manifest must be an object')
  const manifest = value as Partial<Manifest>
  if (manifest.version !== 1 || !Array.isArray(manifest.contacts) || !Array.isArray(manifest.targetDatabases)) {
    throw new Error('Manifest version or shape is invalid')
  }
  if (manifest.contacts.length !== 7) throw new Error('Exactly seven contacts are required')
  const ids = new Set<string>()
  for (const entry of manifest.contacts) {
    if (!entry || typeof entry !== 'object' || !entry.personId || !entry.name || !entry.centerSlug || !entry.contact) {
      throw new Error('Every contact requires personId, name, centerSlug, and contact')
    }
    if (ids.has(entry.personId)) throw new Error(`Duplicate personId ${entry.personId}`)
    ids.add(entry.personId)
    if (!PHONE_PATTERN.test(entry.contact.trim())) throw new Error(`Invalid phone format for ${entry.name}`)
  }
  return manifest as Manifest
}

async function main() {
  const targetDatabase = requiredArgument('--database')
  if (!['hsd', 'hsd_test', 'hsd_dev'].includes(targetDatabase)) throw new Error('Unsupported database target')
  if (databaseName() !== targetDatabase) throw new Error(`DATABASE_URL target mismatch: expected ${targetDatabase}, got ${databaseName()}`)

  const manifestPath = requiredArgument('--manifest')
  const manifestSha = requiredArgument('--manifest-sha').toLowerCase()
  const rawManifest = await readFile(manifestPath)
  const actualSha = createHash('sha256').update(rawManifest).digest('hex')
  if (actualSha !== manifestSha) throw new Error(`Manifest SHA-256 mismatch: expected ${manifestSha}, got ${actualSha}`)
  const manifest = parseManifest(JSON.parse(rawManifest.toString('utf8')))
  if (!manifest.targetDatabases.includes(targetDatabase)) throw new Error(`Manifest does not authorize ${targetDatabase}`)

  const rows = [] as Array<{ entry: ContactEntry; person: { id: string; name: string; status: string; contact: string | null }; center: { slug: string } | null }>
  for (const entry of manifest.contacts) {
    const position = await prisma.organizationPosition.findFirst({
      where: { personId: entry.personId, type: 'CENTER_MINISTER', revokedAt: null, center: { slug: entry.centerSlug } },
      select: { person: { select: { id: true, name: true, status: true, contact: true } }, center: { select: { slug: true } } },
    })
    if (!position) throw new Error(`Active CENTER_MINISTER position not found for ${entry.name}`)
    if (position.person.name !== entry.name) throw new Error(`Name mismatch for ${entry.personId}`)
    if (position.person.status !== 'FORMAL_MEMBER') throw new Error(`Person ${entry.name} is not FORMAL_MEMBER`)
    if (position.person.contact && position.person.contact !== entry.contact.trim()) {
      throw new Error(`Non-empty contact conflict for ${entry.name}`)
    }
    rows.push({ entry, person: position.person, center: position.center })
  }

  const changes = rows.filter(({ person, entry }) => person.contact !== entry.contact.trim())
  console.log(JSON.stringify({ database: targetDatabase, status: changes.length ? 'READY' : 'NO_CHANGE', count: changes.length, contacts: changes.map(({ entry }) => ({ personId: entry.personId, name: entry.name, centerSlug: entry.centerSlug, contact: masked(entry.contact.trim()) })) }, null, 2))
  if (!process.argv.includes('--apply')) return
  if (requiredArgument('--confirm') !== targetDatabase) throw new Error(`--confirm must equal ${targetDatabase}`)
  if (!changes.length) return

  await prisma.$transaction(async (tx) => {
    for (const { entry, person } of changes) {
      const contact = entry.contact.trim()
      await tx.person.update({ where: { id: person.id }, data: { contact, version: { increment: 1 } } })
      await tx.auditEvent.create({ data: {
        actorAccountId: null,
        actorType: 'SYSTEM',
        action: 'person.contact.configured',
        targetType: 'person',
        targetId: person.id,
        before: { contactConfigured: Boolean(person.contact) },
        after: { contactConfigured: true, last4: contact.slice(-4) },
        reason: 'Approved center minister contact synchronization',
        requestId: `center-minister-contact-sync-${targetDatabase}`,
      } })
    }
  })
  console.log(JSON.stringify({ database: targetDatabase, status: 'APPLIED', count: changes.length }))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
