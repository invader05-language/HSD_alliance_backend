import { createHash, randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { Account, Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'

export interface AuthRequestContext {
  now: Date
  ipAddress?: string
  userAgent?: string
  requestId: string
  sessionScope?: string
}

export interface SessionCreateOptions {
  rememberMe?: boolean
  transaction?: Prisma.TransactionClient
}

export interface CreatedSession {
  sessionId: string
  sessionToken: string
  csrfToken: string
  expiresAt: Date
  mustChangePassword: boolean
}

export interface ResolvedSession {
  sessionId: string
  expiresAt: Date
  account: {
    id: string
    username: string
    adminLevel: string
    adminCenterId: string | null
    adminCenter: {
      id: string
      name: string
    } | null
    mustChangePassword: boolean
    version: number
    person: {
      id: string
      studentId: string
      name: string
      status: string
    }
  }
}

type SessionWriter = PrismaService | Prisma.TransactionClient

const SESSION_ACTIVITY_WRITE_INTERVAL_MS = 5 * 60 * 1000
const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex')
const sessionTokenHash = (token: string, scope?: string): string =>
  tokenHash(scope ? `${scope}\0${token}` : token)
const csrfTokenForSession = (sessionToken: string): string => createHash('sha256')
  .update('hsd-csrf-v1\0')
  .update(sessionToken)
  .digest('base64url')
const rawToken = (): string => randomBytes(32).toString('base64url')

@Injectable()
export class SessionService {
  constructor(private readonly prisma: PrismaService) {}

  async create(account: Pick<Account, 'id' | 'mustChangePassword'>, context: AuthRequestContext, options: SessionCreateOptions = {}): Promise<CreatedSession> {
    const sessionToken = rawToken()
    const csrfToken = csrfTokenForSession(sessionToken)
    const expiresAt = new Date(context.now.getTime() + (options.rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000))
    const writer: SessionWriter = options.transaction ?? this.prisma
    const session = await writer.session.create({
      data: {
        accountId: account.id,
        tokenHash: sessionTokenHash(sessionToken, context.sessionScope),
        csrfTokenHash: tokenHash(csrfToken),
        expiresAt,
        lastSeenAt: context.now,
        ipHash: context.ipAddress ? tokenHash(context.ipAddress) : null,
        userAgent: context.userAgent,
      },
    })

    return { sessionId: session.id, sessionToken, csrfToken, expiresAt, mustChangePassword: account.mustChangePassword }
  }

  async resolve(rawSessionToken: string, now = new Date(), scope?: string): Promise<ResolvedSession | null> {
    const session = await this.prisma.session.findFirst({
      where: {
        tokenHash: sessionTokenHash(rawSessionToken, scope),
        revokedAt: null,
        expiresAt: { gt: now },
        account: { status: 'ENABLED' },
      },
      select: {
        id: true,
        expiresAt: true,
        account: {
          select: {
            id: true,
            username: true,
            adminLevel: true,
            adminCenterId: true,
            adminCenter: { select: { id: true, name: true } },
            mustChangePassword: true,
            version: true,
            person: { select: { id: true, studentId: true, name: true, status: true } },
          },
        },
      },
    })
    if (!session) return null

    await this.prisma.session.updateMany({
      where: {
        id: session.id,
        revokedAt: null,
        lastSeenAt: { lte: new Date(now.getTime() - SESSION_ACTIVITY_WRITE_INTERVAL_MS) },
      },
      data: { lastSeenAt: now },
    })
    return { sessionId: session.id, expiresAt: session.expiresAt, account: session.account }
  }

  async refreshCsrfToken(sessionId: string, rawSessionToken: string, now = new Date(), scope?: string): Promise<string | null> {
    const csrfToken = csrfTokenForSession(rawSessionToken)
    const refreshed = await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        tokenHash: sessionTokenHash(rawSessionToken, scope),
        revokedAt: null,
        expiresAt: { gt: now },
        account: { status: 'ENABLED' },
      },
      data: { csrfTokenHash: tokenHash(csrfToken) },
    })
    return refreshed.count === 1 ? csrfToken : null
  }

  async validateCsrfToken(rawSessionToken: string, rawCsrfToken: string, scope?: string): Promise<boolean> {
    const resolved = await this.resolve(rawSessionToken, undefined, scope)
    if (!resolved) return false
    const session = await this.prisma.session.findUnique({
      where: { id: resolved.sessionId },
      select: { csrfTokenHash: true, revokedAt: true, expiresAt: true },
    })
    const candidateHash = tokenHash(rawCsrfToken)
    return Boolean(
      session
      && !session.revokedAt
      && session.expiresAt > new Date()
      && session.csrfTokenHash === candidateHash,
    )
  }

  async revoke(rawSessionToken: string, now: Date, scope?: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { tokenHash: sessionTokenHash(rawSessionToken, scope), revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    })
  }

  async revokeAll(accountId: string, now: Date, transaction?: Prisma.TransactionClient): Promise<void> {
    const writer: SessionWriter = transaction ?? this.prisma
    await writer.session.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: now } })
  }
}
