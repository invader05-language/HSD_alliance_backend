import { PrismaClient } from '@prisma/client'
import { PasswordService } from '../../src/auth/password.service'
import { personFixture } from './database'

export const testOrigin = 'http://frontend.test'

const cookiePairs = (setCookie: string | string[] | undefined): string[] => {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []
  return values.map((value) => value.split(';', 1)[0])
}

export const sessionCookie = (setCookie: string | string[] | undefined): string => {
  const cookie = cookiePairs(setCookie).find((value) => value.startsWith('hsd_session='))
  if (!cookie) throw new Error('Expected hsd_session Set-Cookie header')
  return cookie
}

export const authCookies = (setCookie: string | string[] | undefined): string => {
  const cookies = cookiePairs(setCookie)
  if (!cookies.some((cookie) => cookie.startsWith('hsd_session='))) throw new Error('Expected hsd_session Set-Cookie header')
  if (!cookies.some((cookie) => cookie.startsWith('hsd_csrf='))) throw new Error('Expected hsd_csrf Set-Cookie header')
  return cookies.join('; ')
}

export const csrfCookie = (setCookie: string | string[] | undefined): string => {
  const cookie = cookiePairs(setCookie).find((value) => value.startsWith('hsd_csrf='))
  if (!cookie) throw new Error('Expected hsd_csrf Set-Cookie header')
  return cookie
}

export async function createLoginAccount(
  prisma: PrismaClient,
  username: string,
  options: {
    password?: string
    mustChangePassword?: boolean
    adminLevel?: 'MEMBER' | 'ADMIN' | 'OWNER'
    adminCenterId?: string
    studentId?: string
  } = {},
) {
  const passwords = new PasswordService()
  const person = await prisma.person.create({ data: personFixture(options.studentId ?? `student-${username}`) })
  return prisma.account.create({
    data: {
      personId: person.id,
      username,
      passwordHash: await passwords.hash(options.password ?? 'safe-password'),
      mustChangePassword: options.mustChangePassword ?? false,
      adminLevel: options.adminLevel ?? 'MEMBER',
      adminCenterId: options.adminCenterId,
    },
    include: { person: true },
  })
}
