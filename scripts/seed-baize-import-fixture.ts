import { readFile } from 'node:fs/promises'
import { PrismaClient } from '@prisma/client'
import { PasswordService } from '../src/auth/password.service'

if (process.env.NODE_ENV === 'production' && process.env.HSD_IMPORT_FIXTURE !== '1') {
  throw new Error('REFUSE_PRODUCTION_FIXTURE')
}

const manifestPath = process.argv[2] ?? '.tmp/baize-project-import/manifest.json'
type ImportManifest = {
  centerSlug: string
  projects: Array<{ memberNames: string[]; memberStudentIds: string[] }>
}
const prisma = new PrismaClient()
const passwords = new PasswordService()

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as ImportManifest
  const center = await prisma.center.upsert({
    where: { slug: manifest.centerSlug },
    update: { name: '白泽开发中心', active: true },
    create: { slug: manifest.centerSlug, name: '白泽开发中心', active: true },
  })
  const members = new Map<string, { studentId: string; name: string }>()
  for (const project of manifest.projects) {
    for (let index = 0; index < project.memberStudentIds.length; index += 1) {
      const studentId = project.memberStudentIds[index]
      const name = project.memberNames[index]
      const existing = members.get(studentId)
      if (existing && existing.name !== name) throw new Error(`STUDENT_ID_NAME_CONFLICT:${studentId}`)
      members.set(studentId, { studentId, name })
    }
  }
  await prisma.$transaction(async (tx) => {
    for (const member of members.values()) {
      const person = await tx.person.upsert({
        where: { studentId: member.studentId },
        update: { name: member.name, grade: member.studentId.slice(0, 4), className: '白泽项目成员', status: 'FORMAL_MEMBER', publicProfileEnabled: true },
        create: { studentId: member.studentId, name: member.name, grade: member.studentId.slice(0, 4), className: '白泽项目成员', status: 'FORMAL_MEMBER', publicProfileEnabled: true },
      })
      const membership = await tx.centerMembership.findUnique({ where: { personId: person.id } })
      if (membership && membership.centerId !== center.id) throw new Error(`MEMBER_CENTER_CONFLICT:${member.studentId}`)
      await tx.centerMembership.upsert({
        where: { personId: person.id },
        update: { centerId: center.id, duty: 'REGULAR', endedAt: null, source: 'DIRECT_ENTRY' },
        create: { personId: person.id, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      })
    }
    const ownerStudentId = '999999999999'
    const ownerPerson = await tx.person.upsert({
      where: { studentId: ownerStudentId },
      update: { name: '集成测试负责人', grade: '2026', className: '白泽集成测试', status: 'FORMAL_MEMBER' },
      create: { studentId: ownerStudentId, name: '集成测试负责人', grade: '2026', className: '白泽集成测试', status: 'FORMAL_MEMBER' },
    })
    await tx.centerMembership.upsert({
      where: { personId: ownerPerson.id },
      update: { centerId: center.id, duty: 'CORE', endedAt: null, source: 'DIRECT_ENTRY' },
      create: { personId: ownerPerson.id, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
    })
    await tx.account.upsert({
      where: { username: 'integration-owner' },
      update: { personId: ownerPerson.id, adminLevel: 'OWNER', adminCenterId: null, status: 'ENABLED', passwordHash: await passwords.hash('integration-owner-password'), mustChangePassword: false },
      create: { username: 'integration-owner', personId: ownerPerson.id, adminLevel: 'OWNER', status: 'ENABLED', passwordHash: await passwords.hash('integration-owner-password'), mustChangePassword: false },
    })
  })
  console.log(JSON.stringify({ centerId: center.id, memberCount: members.size, account: 'integration-owner', password: 'integration-owner-password' }, null, 2))
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1 }).finally(async () => { await prisma.$disconnect() })
