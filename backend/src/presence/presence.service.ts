import { Injectable, Logger } from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';

const ONLINE_WINDOW_MS = 90_000;

export interface OnlinePlace {
  screen: string;
  count: number;
}

export interface OnlineUser {
  id: string;
  displayName: string | null;
  username: string | null;
  role: string | null;
  screen: string;
  platform: string;
  lastSeenAt: string;
}

@Injectable()
export class PresenceService {
  private readonly logger = new Logger(PresenceService.name);

  async heartbeat(
    firebaseUid: string,
    screen: unknown,
    platform: unknown,
  ): Promise<{ ok: true }> {
    const supabase = getSupabaseClient();
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id')
      .eq('firebase_uid', firebaseUid)
      .maybeSingle();
    if (userError || !user?.id) return { ok: true };

    const { error } = await supabase.from('user_presence').upsert(
      {
        user_id: user.id,
        screen: cleanScreen(screen),
        platform: cleanPlatform(platform),
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    );
    if (error && !isMissingPresenceTable(error)) {
      this.logger.warn(`Presence heartbeat failed: ${error.message}`);
    }
    return { ok: true };
  }

  async onlineNow(): Promise<{
    online: number;
    windowSeconds: number;
    places: OnlinePlace[];
    users: OnlineUser[];
  }> {
    const supabase = getSupabaseClient();
    const cutoff = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString();
    const { data, error } = await supabase
      .from('user_presence')
      .select('user_id, screen, platform, last_seen_at')
      .gte('last_seen_at', cutoff)
      .order('last_seen_at', { ascending: false })
      .limit(200);

    if (error) {
      if (!isMissingPresenceTable(error)) {
        this.logger.warn(`Online lookup failed: ${error.message}`);
      }
      return { online: 0, windowSeconds: 90, places: [], users: [] };
    }

    const rows = (data ?? []) as Array<{
      user_id: string;
      screen: string;
      platform: string;
      last_seen_at: string;
    }>;
    const ids = rows.map((row) => row.user_id);
    const people = new Map<
      string,
      { display_name: string | null; username: string | null; role: string | null }
    >();
    if (ids.length > 0) {
      const { data: users, error: usersError } = await supabase
        .from('users')
        .select('id, display_name, username, role')
        .in('id', ids);
      if (usersError) {
        this.logger.warn(`Online names failed: ${usersError.message}`);
      } else {
        for (const person of users ?? []) {
          people.set(person.id, person);
        }
      }
    }

    const counts = new Map<string, number>();
    const users: OnlineUser[] = rows.map((row) => {
      const screen = row.screen || 'In the app';
      counts.set(screen, (counts.get(screen) ?? 0) + 1);
      const person = people.get(row.user_id);
      return {
        id: row.user_id,
        displayName: person?.display_name ?? null,
        username: person?.username ?? null,
        role: person?.role ?? null,
        screen,
        platform: row.platform || 'app',
        lastSeenAt: row.last_seen_at,
      };
    });

    const places = [...counts.entries()]
      .map(([screen, count]) => ({ screen, count }))
      .sort((a, b) => b.count - a.count || a.screen.localeCompare(b.screen));

    return {
      online: users.length,
      windowSeconds: ONLINE_WINDOW_MS / 1000,
      places,
      users,
    };
  }
}

function cleanScreen(value: unknown): string {
  const text = String(value ?? '')
    .replace(/[^a-zA-Z0-9 &'./-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'In the app';
  return text.slice(0, 40);
}

function cleanPlatform(value: unknown): string {
  const platform = String(value ?? '').trim().toLowerCase();
  if (platform === 'ios' || platform === 'android' || platform === 'web') {
    return platform;
  }
  return 'app';
}

function isMissingPresenceTable(error: { code?: string; message?: string }): boolean {
  const message = (error.message ?? '').toLowerCase();
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    message.includes('user_presence')
  );
}
