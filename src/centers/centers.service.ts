import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'
import { memberProjection } from '../members/members.service'
import { publicMember } from '../members/public-member.mapper'
import { PrismaService } from '../prisma/prisma.service'

const publiclyVisibleProjectionWhere = {
  person: { is: { status: 'FORMAL_MEMBER' as const } },
  membership: { is: { endedAt: null } },
}

@Injectable()
export class CentersService {
  constructor(private readonly prisma: PrismaService) {}

  async listPublicCenters() {
    const centers = await this.prisma.center.findMany({
      where: { active: true },
      orderBy: [{ slug: 'asc' }],
      select: {
        id: true,
        slug: true,
        name: true,
        _count: {
          select: {
            publicMemberProjections: { where: publiclyVisibleProjectionWhere },
          },
        },
        publicMemberProjections: {
          where: {
            ...publiclyVisibleProjectionWhere,
            membership: { is: { endedAt: null, duty: 'CORE' } },
          },
          select: { id: true },
        },
      },
    })

    const owners = await this.prisma.organizationPosition.findMany({
      where: {
        type: 'ALLIANCE_OWNER',
        revokedAt: null,
        person: { is: publicPersonWhere },
      },
      select: { person: { select: memberProjection } },
      orderBy: [{ appointedAt: 'asc' }, { id: 'asc' }],
    })
    return {
      allianceOwners: owners
        .map(({ person }) => publicMember(person))
        .sort((left, right) => left.publicId.localeCompare(right.publicId)),
      items: centers.map((center) => ({
        publicSlug: center.slug,
        name: center.name,
        publicMemberCount: center._count.publicMemberProjections,
        publicCoreMemberCount: center.publicMemberProjections.length,
      })),
    }
  }

  async getPublicCenter(publicSlug: string) {
    const center = await this.prisma.center.findFirst({
      where: { slug: publicSlug, active: true },
      select: {
        id: true,
        slug: true,
        name: true,
        organizationPositions: {
          where: { type: 'CENTER_MINISTER', revokedAt: null },
          orderBy: [{ appointedAt: 'asc' }, { id: 'asc' }],
          select: { personId: true },
        },
        publicMemberProjections: {
          where: publiclyVisibleProjectionWhere,
          orderBy: [{ publishedAt: 'asc' }, { id: 'asc' }],
          select: { person: { select: memberProjection } },
        },
      },
    })
    if (!center) throw new DomainError('PUBLIC_CENTER_NOT_FOUND', 'Public center does not exist', 404)

    const memberRows = center.publicMemberProjections.map(({ person }) => ({ person, member: publicMember(person) }))
    const members = memberRows.map(({ member }) => member)
    const coreMembers = memberRows.filter(({ member }) => member.duty === 'CORE').map(({ member }) => member)
    const memberByPersonId = new Map(memberRows.map(({ person, member }) => [person.id, member]))
    // Preserve the published member projection order for the public minister
    // list.  `createMany` does not guarantee insertion order for position
    // rows, so ordering directly by `appointedAt` can make this public
    // contract nondeterministic when appointments share a timestamp.
    const ministerIds = new Set(center.organizationPositions.map(({ personId }) => personId))
    const ministers = memberRows
      .filter(({ person }) => ministerIds.has(person.id))
      .map(({ member }) => member)

    return {
      publicSlug: center.slug,
      name: center.name,
      publicMemberCount: members.length,
      publicCoreMemberCount: coreMembers.length,
      ministers,
      members,
      coreMembers,
    }
  }
}

const publicPersonWhere = {
  status: 'FORMAL_MEMBER' as const,
  publicMemberProjection: { is: { membership: { is: { endedAt: null, center: { is: { active: true } } } } } },
}
