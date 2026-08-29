import { readFile } from 'node:fs/promises'
import { PrismaClient } from '@prisma/client'

type Manifest = { contacts: Array<{ personId: string; name: string; centerSlug: string; contact: string }> }
const prisma = new PrismaClient()

async function main() {
  const path = process.argv[2]
  if (!path) throw new Error('Usage: verify-center-minister-contacts <manifest>')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as Manifest
  const results = []
  for (const entry of manifest.contacts) {
    const row = await prisma.organizationPosition.findFirst({
      where: { personId: entry.personId, type: 'CENTER_MINISTER', revokedAt: null, center: { slug: entry.centerSlug } },
      select: { person: { select: { id: true, name: true, status: true, contact: true } } },
    })
    results.push({ personId: entry.personId, name: entry.name, ok: row?.person.name === entry.name && row.person.status === 'FORMAL_MEMBER' && row.person.contact === entry.contact, contact: row?.person.contact ? `${row.person.contact.slice(0, 3)} **** ${row.person.contact.slice(-4)}` : null })
  }
  const failed = results.filter(({ ok }) => !ok)
  console.log(JSON.stringify({ database: new URL(process.env.DATABASE_URL!).pathname.slice(1), ok: failed.length === 0, results }, null, 2))
  if (failed.length) process.exitCode = 1
}

main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => prisma.$disconnect())
