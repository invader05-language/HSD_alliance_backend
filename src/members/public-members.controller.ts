import { Controller, Get, Param } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { MembersService } from './members.service'

@ApiTags('Public directory')
@Controller('public')
export class PublicMembersController {
  constructor(private readonly members: MembersService) {}

  @Get('members')
  @ApiOperation({ summary: 'List publicly visible formal members' })
  list() {
    return this.members.listPublicMembers()
  }

  @Get('members/:publicId')
  @ApiOperation({ summary: 'Read a publicly visible formal member' })
  detail(@Param('publicId') publicId: string) {
    return this.members.getPublicMember(publicId)
  }

  @Get('core-members')
  @ApiOperation({ summary: 'List publicly visible core members' })
  coreMembers() {
    return this.members.listPublicCoreMembers()
  }
}
