import { Body, Controller, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/user.decorator';
import type { FirebaseUser } from '../auth/decorators/user.decorator';
import { PresenceService } from './presence.service';

@Controller('presence')
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  /** Signed-in clients say which screen they are on. */
  @Post()
  heartbeat(
    @CurrentUser() user: FirebaseUser,
    @Body() body: { screen?: string; platform?: string },
  ) {
    return this.presence.heartbeat(user.uid, body?.screen, body?.platform);
  }
}
