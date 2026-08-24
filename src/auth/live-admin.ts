import { AccountStatus, AdminLevel, Prisma } from '@prisma/client'
import { DomainError } from '../common/errors/domain-error'

export type LiveAdmin = { adminLevel: AdminLevel; adminCenterId: string | null }

export async function readLiveAdmin(
  prisma: Pick<Prisma.TransactionClient, 'account'>,
  accountId: string,
): Promise<LiveAdmin> {
  const account = await prisma.account.findUnique({
    where: { id: accountId },
    select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true },
  })
  if (!account || account.status !== AccountStatus.ENABLED || account.mustChangePassword
    || (account.adminLevel !== AdminLevel.OWNER && account.adminLevel !== AdminLevel.ADMIN)) {
    throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
  }
  if (account.adminLevel === AdminLevel.ADMIN && !account.adminCenterId) {
    throw new DomainError('FORBIDDEN', 'Administrator access requires a center scope', 403)
  }
  return { adminLevel: account.adminLevel, adminCenterId: account.adminCenterId }
}

/**
 * Re-reads authorization while holding the actor row lock.  Controllers may
 * only use their guard result as request context; this is the authorization
 * fact used by transactional admin work.
 */
export async function requireLiveAdmin(tx: Prisma.TransactionClient, accountId: string): Promise<LiveAdmin> {
  await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
  const account = await tx.account.findUnique({ where: { id: accountId }, select: { status: true, adminLevel: true, adminCenterId: true } })
  if (!account || account.status !== AccountStatus.ENABLED || (account.adminLevel !== AdminLevel.OWNER && account.adminLevel !== AdminLevel.ADMIN)) {
    throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
  }
  if (account.adminLevel === AdminLevel.ADMIN && !account.adminCenterId) {
    throw new DomainError('FORBIDDEN', 'Administrator access requires a center scope', 403)
  }
  return account
}

export function requireLiveAdminScope(actor: LiveAdmin, centerId: string, error: () => DomainError): void {
  if (actor.adminLevel !== AdminLevel.OWNER && actor.adminCenterId !== centerId) throw error()
}

export async function requireLiveOwner(tx: Prisma.TransactionClient, accountId: string, capability: 'portal.configure' | 'portal.publish'): Promise<void> {
  await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
  const account = await tx.account.findUnique({ where: { id: accountId }, select: { status: true, adminLevel: true, mustChangePassword: true } })
  if (account?.status !== AccountStatus.ENABLED || account.mustChangePassword || account.adminLevel !== AdminLevel.OWNER) {
    throw new DomainError('HELP_PERMISSION_REQUIRED', `Help ${capability} permission is required`, 403)
  }
}
