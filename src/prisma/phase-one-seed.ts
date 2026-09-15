import { PrismaClient } from '@prisma/client'
import { PasswordService } from '../auth/password.service'
import { assertPasswordPolicy, INITIAL_PASSWORD } from '../auth/password-policy'

export const PHASE_ONE_CENTERS = [
  { slug: 'baize-development', name: '白泽开发中心' },
  { slug: 'new-media', name: '新媒体中心' },
  { slug: 'tuowei-planning', name: '拓维策划中心' },
  { slug: 'talent-development', name: '人才发展中心' },
] as const

export interface BootstrapEnvironment extends Record<string, string | undefined> {
  NODE_ENV?: string
  BOOTSTRAP_OWNER_STUDENT_ID?: string
  BOOTSTRAP_OWNER_NAME?: string
  BOOTSTRAP_OWNER_GRADE?: string
  BOOTSTRAP_OWNER_CLASS_NAME?: string
  BOOTSTRAP_OWNER_PASSWORD?: string
}

type PrismaDatabase = Pick<PrismaClient, '$transaction' | 'center'>

export async function bootstrapPhaseOne(
  prisma: PrismaDatabase,
  environment: BootstrapEnvironment = process.env,
): Promise<void> {
  const password = ownerPassword(environment)
  if (environment.NODE_ENV === 'production' && (!password || password === INITIAL_PASSWORD)) {
    throw new Error('BOOTSTRAP_OWNER_PASSWORD must be explicitly set to a non-default value in production')
  }
  if (password) assertPasswordPolicy(password)

  await prisma.$transaction(async (transaction) => {
    for (const center of PHASE_ONE_CENTERS) {
      const bySlug = await transaction.center.findUnique({ where: { slug: center.slug } })
      if (bySlug) {
        if (bySlug.name === center.name && bySlug.active) continue
        const canonicalNameOwner = await transaction.center.findUnique({ where: { name: center.name } })
        if (canonicalNameOwner && canonicalNameOwner.id !== bySlug.id) {
          throw new Error(`Cannot reconcile center ${center.slug}: its canonical name is assigned to ${canonicalNameOwner.slug}`)
        }
        await transaction.center.update({
          where: { id: bySlug.id },
          data: { name: center.name, active: true },
        })
        continue
      }

      const byName = await transaction.center.findUnique({ where: { name: center.name } })
      if (byName) {
        throw new Error(`Cannot seed center ${center.slug}: its display name is already assigned to ${byName.slug}`)
      }
      await transaction.center.create({ data: center })
    }

    const owner = ownerInput(environment)
    if (!owner) return

    const initialPassword = password ?? INITIAL_PASSWORD
    const mustChangePassword = initialPassword === INITIAL_PASSWORD

    const existingPerson = await transaction.person.findUnique({
      where: { studentId: owner.studentId },
      include: { account: true },
    })
    const existingAccount = await transaction.account.findUnique({ where: { username: owner.studentId } })
    if (existingAccount) {
      if (existingPerson?.account?.id !== existingAccount.id) {
        throw new Error('Cannot bootstrap owner: student ID is already assigned to a different account')
      }
      if (existingAccount.adminLevel !== 'OWNER') {
        throw new Error('Cannot bootstrap owner: account already exists without owner qualification')
      }
      return
    }
    if (existingPerson?.account) {
      throw new Error('Cannot bootstrap owner: person is already bound to another account')
    }
    if (existingPerson && existingPerson.status !== 'FORMAL_MEMBER') {
      throw new Error('Cannot bootstrap owner: an existing preparatory person must be promoted through administration')
    }

    const person = existingPerson ?? await transaction.person.create({
      data: {
        studentId: owner.studentId,
        name: owner.name,
        grade: owner.grade,
        className: owner.className,
        status: 'FORMAL_MEMBER',
      },
    })
    const hash = await new PasswordService().hash(initialPassword)
    await transaction.account.create({
      data: {
        personId: person.id,
        username: owner.studentId,
        passwordHash: hash,
        adminLevel: 'OWNER',
        mustChangePassword,
      },
    })
  })
}

function ownerInput(environment: BootstrapEnvironment): {
  studentId: string
  name: string
  grade: string
  className: string
  personId?: never
} | undefined {
  const values = [
    environment.BOOTSTRAP_OWNER_STUDENT_ID,
    environment.BOOTSTRAP_OWNER_NAME,
    environment.BOOTSTRAP_OWNER_GRADE,
    environment.BOOTSTRAP_OWNER_CLASS_NAME,
  ].map((value) => value?.trim())
  if (values.some((value) => !value)) return undefined
  return { studentId: values[0]!, name: values[1]!, grade: values[2]!, className: values[3]! }
}

function ownerPassword(environment: BootstrapEnvironment): string | undefined {
  return environment.BOOTSTRAP_OWNER_PASSWORD?.trim() || undefined
}
