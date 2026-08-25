import { CanActivate, ExecutionContext, Injectable, NotFoundException } from '@nestjs/common'

/** Keep legacy help data testable while making the retired production routes unreachable. */
@Injectable()
export class HelpRetiredGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    if (process.env.NODE_ENV === 'test' || process.env.TEST_DATABASE_URL) return true
    throw new NotFoundException('Help Center is retired')
  }
}
