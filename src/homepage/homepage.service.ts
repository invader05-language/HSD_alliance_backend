import { Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'

const publicMemberProjectionWhere = {
  person: { is: { status: 'FORMAL_MEMBER' as const } },
  membership: { is: { endedAt: null, center: { is: { active: true } } } },
}
@Injectable()
export class HomepageService {
  constructor(private readonly prisma: PrismaService) {}

  async publicStats() {
    const [formalMembers, coreMembers, activeCenters, publishedProjects] = await Promise.all([
      this.prisma.publicMemberProjection.count({ where: publicMemberProjectionWhere }),
      this.prisma.publicMemberProjection.count({ where: { ...publicMemberProjectionWhere, membership: { is: { endedAt: null, duty: 'CORE', center: { is: { active: true } } } } } }),
      this.prisma.center.count({ where: { active: true } }),
      this.prisma.project.count({ where: { status: 'PUBLISHED', publishedRevisionId: { not: null } } }),
    ])

    return { formalMembers, coreMembers, activeCenters, publishedProjects }
  }
}
