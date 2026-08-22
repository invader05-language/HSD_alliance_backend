import { createHash } from 'node:crypto'
import { HonorDatePrecision, Prisma, PrismaClient, type HonorDatePrecision as HonorDatePrecisionValue } from '@prisma/client'

export type MemberHonorImport = {
  stableKey: string
  title: string
  type: string
  description: string
  awardedAt: string
  awardedDatePrecision: HonorDatePrecisionValue
}
export type MemberProfileImport = {
  studentId: string
  name: string
  centerSlug: string
  avatar?: {
    path: string
    sha256: string
    mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
    byteSize: number
  }
  honors: MemberHonorImport[]
}

export type MemberProfileManifest = {
  batchKey: string
  members: MemberProfileImport[]
}

export type MemberProfileSnapshot = {
  studentId: string
  personId: string
  name: string
  status: string
  centerSlug: string
  membershipActive: boolean
  publicProfileEnabled: boolean
  avatarAssetId: string | null
  avatarApproved: boolean
  importedHonorKeys: string[]
}

export type MemberProfilePlan = {
  ok: boolean
  errors: Array<{ code: string; studentId?: string; stableKey?: string; message: string }>
  avatarCount: number
  honorCount: number
  memberCount: number
  snapshotSha256: string
}

type MemberProfileDb = PrismaClient | Prisma.TransactionClient

const HONOR_DATE_PRECISIONS = new Set<string>(Object.values(HonorDatePrecision))

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, nested]) => [key, canonicalize(nested)]))
  }
  return value
}

export const hashMemberProfileSnapshot = (snapshot: unknown) => createHash('sha256').update(JSON.stringify(canonicalize(snapshot))).digest('hex')

export async function currentMemberProfileDatabase(db: MemberProfileDb): Promise<string> {
  const row = (await db.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`).at(0)
  if (!row?.current_database) throw new Error('DATABASE_UNAVAILABLE')
  return row.current_database
}

export async function readMemberProfileSnapshot(db: MemberProfileDb, manifest: MemberProfileManifest): Promise<MemberProfileSnapshot[]> {
  const ids = manifest.members.map((member) => member.studentId)
  const people = await db.person.findMany({
    where: { studentId: { in: ids } },
    select: {
      id: true, studentId: true, name: true, status: true, avatarAssetId: true, avatarApproved: true, publicProfileEnabled: true,
      membership: { select: { endedAt: true, center: { select: { slug: true } } } },
      honors: { where: { deletedAt: null }, select: { proofReference: true } },
    },
    orderBy: { studentId: 'asc' },
  })
  return people.map((person) => ({
    studentId: person.studentId,
    personId: person.id,
    name: person.name,
    status: person.status,
    centerSlug: person.membership?.center.slug ?? '',
    membershipActive: person.membership?.endedAt === null,
    publicProfileEnabled: person.publicProfileEnabled,
    avatarAssetId: person.avatarAssetId,
    avatarApproved: person.avatarApproved,
    importedHonorKeys: person.honors.map((honor) => honor.proofReference).filter((value) => value.startsWith('member-enrichment:')),
  }))
}

export function buildMemberProfilePlan(manifest: MemberProfileManifest, snapshot: MemberProfileSnapshot[]): MemberProfilePlan {
  const errors: MemberProfilePlan['errors'] = []
  const expected = new Map(manifest.members.map((member) => [member.studentId, member]))
  const actual = new Map(snapshot.map((person) => [person.studentId, person]))
  const stableKeys = new Set<string>()
  for (const member of manifest.members) {
    const person = actual.get(member.studentId)
    if (!person) { errors.push({ code: 'MEMBER_NOT_FOUND', studentId: member.studentId, message: 'student id is not present in database' }); continue }
    if (person.name !== member.name) errors.push({ code: 'MEMBER_NAME_MISMATCH', studentId: member.studentId, message: 'name does not match database' })
    if (person.centerSlug !== member.centerSlug) errors.push({ code: 'MEMBER_CENTER_MISMATCH', studentId: member.studentId, message: 'center does not match database' })
    if (person.status !== 'FORMAL_MEMBER' || !person.membershipActive) errors.push({ code: 'MEMBER_NOT_FORMAL_ACTIVE', studentId: member.studentId, message: 'member must have an active formal membership' })
    if (member.avatar) {
      if (!/^[a-f0-9]{64}$/.test(member.avatar.sha256)) errors.push({ code: 'AVATAR_HASH_INVALID', studentId: member.studentId, message: 'avatar hash is invalid' })
      if (member.avatar.byteSize <= 0 || member.avatar.byteSize > 10 * 1024 * 1024) errors.push({ code: 'AVATAR_SIZE_INVALID', studentId: member.studentId, message: 'avatar exceeds image size limit' })
    }
    for (const honor of member.honors) {
      if (!honor.stableKey || stableKeys.has(honor.stableKey)) errors.push({ code: 'HONOR_STABLE_KEY_DUPLICATE', studentId: member.studentId, stableKey: honor.stableKey, message: 'honor stable key is missing or duplicated' })
      stableKeys.add(honor.stableKey)
      if (!honor.title.trim() || !honor.type.trim()) errors.push({ code: 'HONOR_REQUIRED_FIELD_MISSING', studentId: member.studentId, stableKey: honor.stableKey, message: 'honor title and type are required' })
      if (!/^\d{4}-\d{2}-\d{2}$/.test(honor.awardedAt)) errors.push({ code: 'HONOR_DATE_INVALID', studentId: member.studentId, stableKey: honor.stableKey, message: 'honor anchor date must be YYYY-MM-DD' })
      if (!HONOR_DATE_PRECISIONS.has(String(honor.awardedDatePrecision))) errors.push({ code: 'HONOR_DATE_PRECISION_INVALID', studentId: member.studentId, stableKey: honor.stableKey, message: 'honor date precision is not supported' })
    }
  }
  for (const studentId of actual.keys()) if (!expected.has(studentId)) errors.push({ code: 'UNEXPECTED_MEMBER_IN_SNAPSHOT', studentId, message: 'database returned a member outside the manifest' })
  return {
    ok: errors.length === 0,
    errors,
    avatarCount: manifest.members.filter((member) => Boolean(member.avatar)).length,
    honorCount: manifest.members.reduce((total, member) => total + member.honors.length, 0),
    memberCount: manifest.members.length,
    snapshotSha256: hashMemberProfileSnapshot(snapshot),
  }
}
