import {
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import type { RealtimeChannel } from '@supabase/supabase-js';

/**
 * Tells a user's open DM screens to reload. The payload has no message body:
 * clients are anonymous on Supabase, so the channel only means "check again"
 * and the authenticated API returns the thread.
 */
@Injectable()
export class DmRealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(DmRealtimeService.name);
  private readonly channels = new Map<string, RealtimeChannel>();
  private readonly ready = new Map<string, boolean>();
  private readonly readyPromises = new Map<string, Promise<void>>();

  async onModuleDestroy() {
    for (const channel of this.channels.values()) {
      await channel.unsubscribe();
    }
    this.channels.clear();
    this.ready.clear();
    this.readyPromises.clear();
  }

  ping(userIds: Array<string | null | undefined>): void {
    const ids = [...new Set(userIds.map((id) => (id ?? '').trim()).filter(Boolean))];
    for (const id of ids) {
      void this.send(id);
    }
  }

  private channelName(userId: string): string {
    return `dm-user:${userId}`;
  }

  private async ensure(userId: string): Promise<void> {
    if (this.channels.has(userId)) return;
    const channel = getSupabaseClient().channel(this.channelName(userId));
    this.ready.set(userId, false);
    const ready = new Promise<void>((resolve) => {
      channel.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          this.ready.set(userId, true);
          resolve();
        } else if (status === 'CLOSED') {
          this.ready.set(userId, false);
          this.channels.delete(userId);
        }
      });
    });
    this.readyPromises.set(userId, ready);
    this.channels.set(userId, channel);
  }

  private async send(userId: string): Promise<void> {
    try {
      await this.ensure(userId);
      if (!this.ready.get(userId)) {
        const pending = this.readyPromises.get(userId);
        if (!pending) return;
        await Promise.race([
          pending,
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      }
      if (!this.ready.get(userId)) return;
      const channel = this.channels.get(userId);
      if (!channel) return;
      await channel.send({
        type: 'broadcast',
        event: 'inbox',
        payload: { at: Date.now() },
      });
    } catch (error) {
      this.logger.warn(
        `DM ping failed for ${userId}: ${(error as Error).message}`,
      );
    }
  }
}
