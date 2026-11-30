import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import { signSongAudioUrl } from '../common/song-audio.util';
import {
  deleteStoredObject,
  storageKeyFromUrl,
  uploadStoredObject,
} from '../common/media-store';
import { getFirebaseAuth } from '../config/firebase.config';
import { revokeAppleAuthorizationCode } from '../users/apple-token-revoke';
import Stripe from 'stripe';
import { EmailService } from '../email/email.service';
import { RadioService } from '../radio/radio.service';
import { PushNotificationService } from '../push-notifications/push-notification.service';
import {
  DEFAULT_STATION_ID,
  normalizeSongStationId,
  STATION_IDS,
} from '../radio/station.constants';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ensureWelcomePlacements } from '../credits/welcome-placements';
import {
  copyrightMatchArtists,
  copyrightMatchTitle,
  copyrightUploaderNoticeBody,
  copyrightUploaderNoticeTitle,
  parseCopyrightMatch,
  type PublicCopyrightMatch,
} from '../copyright/copyright-copy';

export interface BanResult {
  success: boolean;
  userId: string;
  banType: 'hard' | 'shadow';
  tokenRevoked: boolean;
}

function emptyCopyrightMatch(): PublicCopyrightMatch {
  return {
    title: null,
    artists: [],
    album: null,
    label: null,
    score: null,
  };
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);
  private readonly ffmpegConfigured: boolean;
  private readonly songsCache = new Map<string, { data: any[]; updatedAt: number }>();
  private readonly queueCache = new Map<string, { data: any; updatedAt: number }>();
  private readonly cacheTtlMs = 5 * 60 * 1000;
  private readonly minRejectionReasonLength = 10;
  private testFlightInviteInFlight = false;

  constructor(
    private readonly emailService: EmailService,
    private readonly radioService: RadioService,
    private readonly pushNotificationService: PushNotificationService,
  ) {
    const configuredPath = (process.env.FFMPEG_PATH || '').trim();
    const bundledPath = typeof ffmpegStatic === 'string' ? ffmpegStatic : '';
    const ffmpegPath = configuredPath || bundledPath;
    if (ffmpegPath) {
      ffmpeg.setFfmpegPath(ffmpegPath);
      this.ffmpegConfigured = true;
    } else {
      this.ffmpegConfigured = false;
    }
  }

  async getRadioQueueDebug(radioId: string, limit: number) {
    return this.radioService.getQueueDebug(limit, radioId);
  }

  async getRadioQueue(radioId: string, limit: number) {
    const key = `${radioId}:${limit}`;
    try {
      const queue = await this.radioService.getAdminQueueState(radioId, limit);
      this.queueCache.set(key, { data: queue, updatedAt: Date.now() });
      return queue;
    } catch (err) {
      const cached = this.queueCache.get(key);
      if (cached && Date.now() - cached.updatedAt <= this.cacheTtlMs) {
        return { ...cached.data, stale: true, stale_cached_at: new Date(cached.updatedAt).toISOString() };
      }
      throw err;
    }
  }

  async addRadioQueueEntries(
    radioId: string,
    payload: {
      items: Array<{
        stackId?: string;
        songId?: string;
        source?: 'songs';
      }>;
      position?: number;
      allowDuplicates?: boolean;
    },
  ) {
    return this.radioService.addAdminQueueEntries(radioId, payload);
  }

  async replaceRadioQueue(radioId: string, stackIds: string[]) {
    return this.radioService.replaceAdminQueue(radioId, stackIds);
  }

  async skipRadioQueueTrack(radioId: string) {
    return this.radioService.getNextTrack(radioId, true);
  }

  async removeRadioQueueEntry(
    radioId: string,
    params: {
      position?: number;
      stackId?: string;
      songId?: string;
      source?: 'songs';
    },
  ) {
    return this.radioService.removeAdminQueueEntry(radioId, params);
  }

  async getSongsPendingApproval(filters: {
    status?: string;
    search?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
    copyrightStatus?: string;
  }) {
    const supabase = getSupabaseClient();
    const copyrightStatus = filters.copyrightStatus?.trim().toLowerCase();
    const cacheKey = JSON.stringify({
      status: filters.status ?? null,
      search: filters.search?.trim() ?? null,
      sortBy: filters.sortBy ?? null,
      sortOrder: filters.sortOrder ?? null,
      limit: filters.limit ?? null,
      offset: filters.offset ?? null,
      copyrightStatus: copyrightStatus ?? null,
    });

    let query = supabase.from('songs').select(`
        *,
        users:artist_id (
          id,
          email,
          display_name
        )
      `);

    query = query.is('deleted_at', null);

    // Only filter by status if explicitly provided and NOT 'all'
    if (filters.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }
    // If no status specified, default to pending for backwards compatibility
    else if (!filters.status) {
      query = query.eq('status', 'pending');
    }
    // When status is 'all', no filter is applied

    if (
      copyrightStatus &&
      ['pending', 'checking', 'clear', 'flagged', 'error', 'skipped'].includes(
        copyrightStatus,
      )
    ) {
      query = query.eq('copyright_status', copyrightStatus);
    }

    // Search by title or artist name
    if (filters.search && filters.search.trim()) {
      query = query.ilike('title', `%${filters.search.trim()}%`);
    }

    // Sorting
    const sortBy = filters.sortBy || 'created_at';
    const sortOrder = filters.sortOrder || 'asc';
    const ascending = sortOrder === 'asc';

    // Map frontend sort keys to database columns
    const sortColumnMap: Record<string, string> = {
      title: 'title',
      artist: 'title', // Will sort by title as artist is joined
      created_at: 'created_at',
      status: 'status',
      like_count: 'like_count',
      play_count: 'play_count',
    };
    const sortColumn = sortColumnMap[sortBy] || 'created_at';

    query = query.order(sortColumn, { ascending });

    if (filters.limit) {
      query = query.limit(filters.limit);
    }

    if (filters.offset) {
      query = query.range(
        filters.offset,
        filters.offset + (filters.limit || 50) - 1,
      );
    }

    let { data, error } = await query;
    if (error && this.isMissingRelationError(error)) {
      let fallbackQuery = supabase.from('songs').select(`
        *,
        users:artist_id (
          id,
          email,
          display_name
        )
      `);
      if (filters.status && filters.status !== 'all') {
        fallbackQuery = fallbackQuery.eq('status', filters.status);
      } else if (!filters.status) {
        fallbackQuery = fallbackQuery.eq('status', 'pending');
      }
      if (
        copyrightStatus &&
        ['pending', 'checking', 'clear', 'flagged', 'error', 'skipped'].includes(
          copyrightStatus,
        )
      ) {
        fallbackQuery = fallbackQuery.eq('copyright_status', copyrightStatus);
      }
      if (filters.search && filters.search.trim()) {
        fallbackQuery = fallbackQuery.ilike('title', `%${filters.search.trim()}%`);
      }
      const sortBy = filters.sortBy || 'created_at';
      const sortOrder = filters.sortOrder || 'asc';
      const ascending = sortOrder === 'asc';
      const sortColumnMap: Record<string, string> = {
        title: 'title',
        artist: 'title',
        created_at: 'created_at',
        status: 'status',
        like_count: 'like_count',
        play_count: 'play_count',
      };
      const sortColumn = sortColumnMap[sortBy] || 'created_at';
      fallbackQuery = fallbackQuery.order(sortColumn, { ascending });
      if (filters.limit) {
        fallbackQuery = fallbackQuery.limit(filters.limit);
      }
      if (filters.offset) {
        fallbackQuery = fallbackQuery.range(
          filters.offset,
          filters.offset + (filters.limit || 50) - 1,
        );
      }
      const fallbackRes = await fallbackQuery;
      data = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) {
      const cached = this.songsCache.get(cacheKey);
      if (cached && Date.now() - cached.updatedAt <= this.cacheTtlMs) {
        return cached.data.map((row) => ({
          ...row,
          stale: true,
          stale_cached_at: new Date(cached.updatedAt).toISOString(),
        }));
      }
      throw new BadRequestException(`Failed to fetch songs: ${error.message}`);
    }
    const rows = data ?? [];

    // Enrich each row with real listens / likes from the global tables so the
    // admin dashboard reflects actual engagement rather than stale counters.
    const songIds = rows
      .map((r: { id?: string }) => r?.id)
      .filter((id): id is string => !!id);
    const realListensBySongId = new Map<string, number>();
    const realLikesBySongId = new Map<string, number>();
    const realPlaysBySongId = new Map<string, number>();
    if (songIds.length > 0) {
      const { data: statsRows, error: statsError } = await supabase.rpc(
        'get_artist_song_stats',
        // p_since explicitly null = lifetime stats (do not rely on SQL default).
        { p_song_ids: songIds, p_since: null },
      );
      if (statsError) {
        // Non-fatal: leave the columns blank-with-fallback rather than failing
        // the whole admin page.
      } else {
        for (const row of (statsRows ?? []) as Array<{
          song_id: string;
          plays_count: number | string | null;
          listener_count_sum: number | string | null;
          like_count: number | string | null;
        }>) {
          if (!row?.song_id) continue;
          realPlaysBySongId.set(row.song_id, Number(row.plays_count) || 0);
          realListensBySongId.set(
            row.song_id,
            Number(row.listener_count_sum) || 0,
          );
          realLikesBySongId.set(row.song_id, Number(row.like_count) || 0);
        }
      }
    }
    // Sign audio + sample URLs so admin playback / trim / sample tools keep
    // working now that the `songs` bucket is private. Signed URLs (1h) outlive
    // this cache (5m).
    const enrichedRows = await Promise.all(
      rows.map(async (row: any) => ({
        ...row,
        audio_url: (await signSongAudioUrl(row.audio_url)) ?? row.audio_url,
        sample_url:
          (await signSongAudioUrl(row.sample_url ?? null)) ??
          row.sample_url ??
          null,
        listen_count: realListensBySongId.get(row.id) ?? 0,
        like_count: realLikesBySongId.get(row.id) ?? row.like_count ?? 0,
        play_count_real: realPlaysBySongId.get(row.id) ?? row.play_count ?? 0,
      })),
    );

    if (sortBy === 'like_count' || sortBy === 'play_count') {
      const direction = ascending ? 1 : -1;
      enrichedRows.sort((a, b) => {
        const left =
          sortBy === 'like_count'
            ? Number(a.like_count) || 0
            : Number(a.listen_count) || 0;
        const right =
          sortBy === 'like_count'
            ? Number(b.like_count) || 0
            : Number(b.listen_count) || 0;
        if (left !== right) return (left - right) * direction;
        return String(a.title || '').localeCompare(String(b.title || ''));
      });
    }

    this.songsCache.set(cacheKey, {
      data: enrichedRows,
      updatedAt: Date.now(),
    });
    return enrichedRows;
  }

  /**
   * Take a copyright-flagged song off sale. Listeners keep the stream, and
   * the buy button disappears because is_for_sale is cleared.
   */
  async demonetizeCopyrightedSong(songId: string) {
    const supabase = getSupabaseClient();
    const { data: song, error } = await supabase
      .from('songs')
      .select('id, title, copyright_status, demonetized, is_for_sale')
      .eq('id', songId)
      .is('deleted_at', null)
      .maybeSingle();

    if (error) {
      throw new BadRequestException(
        `Failed to load song: ${error.message}`,
      );
    }
    if (!song) {
      throw new NotFoundException('Song not found');
    }
    if (song.copyright_status !== 'flagged') {
      throw new BadRequestException(
        'Only copyrighted songs can be demonetized',
      );
    }
    if (song.demonetized === true && song.is_for_sale === false) {
      return song;
    }

    const { data: updated, error: updateError } = await supabase
      .from('songs')
      .update({ demonetized: true, is_for_sale: false })
      .eq('id', songId)
      .select('id, title, copyright_status, demonetized, is_for_sale')
      .single();

    if (updateError || !updated) {
      throw new BadRequestException(
        `Failed to demonetize song: ${updateError?.message ?? 'no row returned'}`,
      );
    }
    return updated;
  }

  /**
   * Put a song that just became approved at the front of each of its station
   * queues. The track that is already playing is left alone; this song is next.
   * A failure here must not undo the approval.
   */
  private async queueNewlyApprovedSongNext(song: {
    id: string;
    title?: string;
    station_id?: string | null;
    station_ids?: unknown;
    product_kind?: string | null;
  }) {
    if (song.product_kind === 'beat') return;

    const stations = new Set<string>();
    if (typeof song.station_id === 'string' && song.station_id.trim()) {
      stations.add(normalizeSongStationId(song.station_id));
    }
    if (Array.isArray(song.station_ids)) {
      for (const id of song.station_ids) {
        if (typeof id === 'string' && id.trim()) {
          stations.add(normalizeSongStationId(id));
        }
      }
    }
    if (stations.size === 0) stations.add(DEFAULT_STATION_ID);

    for (const radioId of stations) {
      try {
        this.radioService.clearFreeRotationPoolCache(radioId);
        await this.radioService.addAdminQueueEntries(radioId, {
          items: [{ songId: song.id, source: 'songs' }],
          position: 0,
        });
        this.logger.log(
          `Queued approved song ${song.id} next on ${radioId}`,
        );
      } catch (err) {
        this.logger.warn(
          `Approved song ${song.id} ("${song.title ?? ''}") was not queued next on ${radioId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  async updateSongStatus(
    songId: string,
    status: 'pending' | 'approved' | 'rejected',
    reason?: string,
    adminId?: string,
  ) {
    const supabase = getSupabaseClient();
    const trimmedReason = (reason || '').trim();

    if (status === 'rejected') {
      if (trimmedReason.length < this.minRejectionReasonLength) {
        throw new BadRequestException(
          `A detailed rejection reason is required (at least ${this.minRejectionReasonLength} characters) so the artist knows what to fix.`,
        );
      }
    }

    // Get song with artist info
    const { data: existingSong, error: fetchError } = await supabase
      .from('songs')
      .select(
        'id, status, title, artist_id, copyright_status, copyright_match, users:artist_id(id, email, display_name)',
      )
      .eq('id', songId)
      .single();

    if (fetchError || !existingSong) {
      throw new NotFoundException('Song not found');
    }

    const previousStatus = existingSong.status;
    const now = new Date().toISOString();
    const artistUser = existingSong.users as
      | { id?: string; email?: string; display_name?: string }
      | null;
    const artistName =
      artistUser?.display_name?.trim() ||
      artistUser?.email ||
      'Artist';
    const artistEmail = artistUser?.email || null;

    // Build update object with audit columns
    const updateData: any = {
      status,
      updated_at: now,
      status_changed_at: now,
      status_changed_by: adminId || null,
      status_change_reason: trimmedReason || null,
    };

    if (status === 'rejected') {
      updateData.rejection_reason = trimmedReason;
      updateData.rejected_at = now;
      updateData.admin_free_rotation = false;
      // Keep rejected songs out of every public/rotation query.
      updateData.is_public = false;
    } else if (status === 'pending') {
      // Clear rejection fields when reverting to pending
      updateData.rejection_reason = null;
      updateData.rejected_at = null;
      updateData.admin_free_rotation = false;
      // Pending songs are not public until (re-)approved.
      updateData.is_public = false;
    } else if (status === 'approved') {
      updateData.admin_free_rotation = true;
      // Approval makes the song public so it can enter free rotation (which
      // requires status=approved AND is_public AND admin_free_rotation).
      updateData.is_public = true;
      // Clear any prior rejection so re-approved songs (incl. copyright
      // auto-rejections an admin overrides) are clean and not caught by the
      // 48h rejected-song cleanup cron.
      updateData.rejection_reason = null;
      updateData.rejected_at = null;
      this.radioService.clearEmptyStationCache();
    }

    // Update the song status
    const { data, error } = await supabase
      .from('songs')
      .update(updateData)
      .eq('id', songId)
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to update song status: ${error.message}`,
      );
    }

    if (status === 'approved' && previousStatus !== 'approved') {
      await this.queueNewlyApprovedSongNext(data as {
        id: string;
        title?: string;
        station_id?: string | null;
        station_ids?: unknown;
        product_kind?: string | null;
      });
    }

    // Only send notifications if status actually changed
    if (previousStatus !== status) {
      let notificationType: string;
      let notificationTitle: string;
      let notificationMessage: string;
      const copyrightMatch = parseCopyrightMatch(
        (existingSong as { copyright_match?: unknown }).copyright_match,
      );
      const copyrightFlagged =
        (existingSong as { copyright_status?: string | null })
          .copyright_status === 'flagged' || copyrightMatch != null;
      const copyrightLead =
        status === 'rejected' && copyrightFlagged
          ? copyrightUploaderNoticeBody(copyrightMatch ?? emptyCopyrightMatch())
          : null;

      if (status === 'approved') {
        notificationType = 'song_approved';
        notificationTitle = 'Song Approved!';
        notificationMessage = `Your song "${existingSong.title}" has been approved and is now live on Networx Radio.`;
      } else if (status === 'rejected' && copyrightLead) {
        notificationType = 'song_rejected';
        notificationTitle = copyrightUploaderNoticeTitle(existingSong.title);
        notificationMessage = copyrightLead;
      } else if (status === 'rejected') {
        notificationType = 'song_rejected';
        notificationTitle = 'Song not approved';
        notificationMessage = `Your song "${existingSong.title}" was not approved.\n\nWhy: ${trimmedReason}\n\nYou can fix this and upload again, or contact support within 48 hours if you believe this was a mistake.`;
      } else {
        notificationType = 'song_status_changed';
        notificationTitle = 'Song Status Updated';
        notificationMessage = `Your song "${existingSong.title}" has been moved back to pending review.`;
      }

      // FCM + in-app history for the artist
      void this.pushNotificationService
        .sendPushNotification({
          userId: existingSong.artist_id,
          title: notificationTitle,
          body: notificationMessage,
          data: {
            type: notificationType,
            songId,
            songTitle: existingSong.title,
            previousStatus: String(previousStatus ?? ''),
            newStatus: status,
            reason: trimmedReason,
            action: 'open_studio',
            route: '/studio',
            ...(copyrightLead
              ? {
                  copyrightTitle: copyrightMatchTitle(
                    copyrightMatch ?? emptyCopyrightMatch(),
                  ),
                  copyrightArtists: copyrightMatchArtists(
                    copyrightMatch ?? emptyCopyrightMatch(),
                  ),
                }
              : {}),
          },
        })
        .catch((err) => {
          this.logger.warn(
            `Artist status push failed for song ${songId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });

      this.logger.log(
        `Song ${songId} status changed: ${previousStatus} -> ${status}`,
      );

      if (artistEmail) {
        if (status === 'approved') {
          await this.emailService.sendSongApprovedEmail(
            artistEmail,
            existingSong.title,
          );
        } else if (status === 'rejected') {
          await this.emailService.sendSongRejectedEmail(
            artistEmail,
            existingSong.title,
            trimmedReason,
            copyrightLead,
          );
        }
      }

      // Keep other admins in the loop (especially on rejections with reasons).
      if (status === 'approved' || status === 'rejected') {
        void this.pushNotificationService
          .notifyAdminsSongStatusChange({
            songId,
            songTitle: existingSong.title,
            artistId: existingSong.artist_id,
            artistName,
            artistEmail,
            status,
            reason: trimmedReason || null,
            excludeUserId: adminId || null,
          })
          .catch((err) => {
            this.logger.warn(
              `Admin status fanout failed for song ${songId}: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          });

        if (status === 'rejected') {
          void this.emailAdminsSongRejected({
            songId,
            songTitle: existingSong.title,
            artistName,
            artistEmail,
            reason: trimmedReason,
            excludeUserId: adminId || null,
          }).catch((err) => {
            this.logger.warn(
              `Admin rejection emails failed for song ${songId}: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          });
        }
      }
    }

    return data;
  }

  private getAdminAllowlistEmails(): string[] {
    const raw = process.env.ADMIN_EMAILS || '';
    if (!raw.trim()) return [];
    return raw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
  }

  private async emailAdminsSongRejected(params: {
    songId: string;
    songTitle: string;
    artistName: string;
    artistEmail?: string | null;
    reason: string;
    excludeUserId?: string | null;
  }): Promise<void> {
    const supabase = getSupabaseClient();
    const { data: admins } = await supabase
      .from('users')
      .select('id, email')
      .eq('role', 'admin');

    const emails = new Set<string>();
    for (const admin of admins ?? []) {
      if (params.excludeUserId && admin.id === params.excludeUserId) continue;
      const email = (admin.email || '').trim().toLowerCase();
      if (email) emails.add(email);
    }
    for (const email of this.getAdminAllowlistEmails()) {
      emails.add(email);
    }

    await Promise.allSettled(
      [...emails].map((to) =>
        this.emailService.sendAdminSongRejectedEmail(to, {
          songId: params.songId,
          songTitle: params.songTitle,
          artistName: params.artistName,
          artistEmail: params.artistEmail,
          reason: params.reason,
        }),
      ),
    );
  }

  /**
   * Update song metadata (admin-only): title, station, and artwork URL.
   */
  async updateSongMetadata(
    songId: string,
    dto: {
      title?: string;
      stationId?: string;
      stationIds?: string[];
      artworkUrl?: string | null;
      isExplicit?: boolean;
    },
  ) {
    const supabase = getSupabaseClient();

    const { data: existingSong, error: fetchError } = await supabase
      .from('songs')
      .select('id')
      .eq('id', songId)
      .single();

    if (fetchError || !existingSong) {
      throw new NotFoundException('Song not found');
    }

    const updateData: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (dto.title !== undefined) {
      const title = dto.title.trim();
      if (!title) {
        throw new BadRequestException('Title cannot be empty');
      }
      updateData.title = title;
    }

    const normalizedStationIds = Array.isArray(dto.stationIds)
      ? [
          ...new Set(
            dto.stationIds.map((id) => (id ?? '').trim()).filter(Boolean),
          ),
        ]
      : undefined;

    if (normalizedStationIds !== undefined) {
      if (normalizedStationIds.length === 0) {
        throw new BadRequestException(
          'stationIds must include at least one station',
        );
      }
      const invalid = normalizedStationIds.filter(
        (id) => !STATION_IDS.includes(id as (typeof STATION_IDS)[number]),
      );
      if (invalid.length > 0) {
        throw new BadRequestException(
          `Invalid stationIds: ${invalid.join(', ')}`,
        );
      }
      // Keep primary station for legacy paths; station_ids drives multi-station scope.
      updateData.station_id = normalizedStationIds[0];
      updateData.station_ids = normalizedStationIds;
    } else if (dto.stationId !== undefined) {
      if (
        !STATION_IDS.includes(dto.stationId as (typeof STATION_IDS)[number])
      ) {
        throw new BadRequestException('Invalid stationId');
      }
      updateData.station_id = dto.stationId;
      updateData.station_ids = [dto.stationId];
    }

    if (dto.artworkUrl !== undefined) {
      const artwork =
        typeof dto.artworkUrl === 'string' ? dto.artworkUrl.trim() : '';
      updateData.artwork_url = artwork.length > 0 ? artwork : null;
    }

    if (dto.isExplicit !== undefined) {
      updateData.is_explicit = dto.isExplicit;
    }

    if (Object.keys(updateData).length === 1) {
      throw new BadRequestException('No editable fields provided');
    }

    const { data: updated, error: updateError } = await supabase
      .from('songs')
      .update(updateData)
      .eq('id', songId)
      .select('id, title, station_id, station_ids, artwork_url, is_explicit')
      .single();

    if (updateError || !updated) {
      throw new BadRequestException(
        `Failed to update song metadata: ${updateError?.message || 'unknown error'}`,
      );
    }

    return {
      id: updated.id,
      title: updated.title,
      stationId: updated.station_id ?? null,
      stationIds:
        Array.isArray((updated as { station_ids?: unknown }).station_ids) &&
        ((updated as { station_ids?: unknown[] }).station_ids?.length ?? 0) > 0
          ? ((updated as { station_ids: string[] }).station_ids ?? [])
          : updated.station_id
            ? [updated.station_id]
            : [],
      artworkUrl: updated.artwork_url ?? null,
      isExplicit: updated.is_explicit === true,
    };
  }

  /**
   * Trim a song's audio to a new start/end range and save as a new file in storage.
   * The song row is updated to point to the new trimmed file.
   */
  async trimSongAudio(
    songId: string,
    startSeconds: number,
    endSeconds: number,
  ) {
    const supabase = getSupabaseClient();

    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds)) {
      throw new BadRequestException(
        'startSeconds and endSeconds must be numbers',
      );
    }
    if (startSeconds < 0 || endSeconds <= startSeconds) {
      throw new BadRequestException('Invalid trim range');
    }

    const { data: song, error: fetchError } = await supabase
      .from('songs')
      .select('id, artist_id, title, audio_url, duration_seconds, status')
      .eq('id', songId)
      .single();

    if (fetchError || !song) {
      throw new NotFoundException('Song not found');
    }
    if (!song.audio_url) {
      throw new BadRequestException('Song has no audio source');
    }

    const originalDuration = Number(song.duration_seconds || 0);
    if (originalDuration > 0 && endSeconds > originalDuration) {
      throw new BadRequestException(
        `endSeconds cannot exceed song duration (${originalDuration}s)`,
      );
    }

    // Download source audio (full track lives in the private `songs` bucket).
    const signedSource = (await signSongAudioUrl(song.audio_url)) ?? song.audio_url;
    const sourceResponse = await fetch(signedSource);
    if (!sourceResponse.ok) {
      throw new BadRequestException(
        `Failed to fetch source audio: ${sourceResponse.status} ${sourceResponse.statusText}`,
      );
    }
    const sourceBuffer = Buffer.from(await sourceResponse.arrayBuffer());
    if (!sourceBuffer.length) {
      throw new BadRequestException('Source audio file is empty');
    }

    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const inputPath = join(tmpdir(), `trim-input-${songId}-${runId}.bin`);
    const outputPath = join(tmpdir(), `trim-output-${songId}-${runId}.mp3`);
    const duration = endSeconds - startSeconds;
    try {
      if (!this.ffmpegConfigured) {
        throw new BadRequestException(
          'FFmpeg is not configured on the server. Set FFMPEG_PATH or install ffmpeg.',
        );
      }
      await fs.writeFile(inputPath, sourceBuffer);

      try {
        await new Promise<void>((resolve, reject) => {
          ffmpeg(inputPath)
            .seekInput(startSeconds)
            .duration(duration)
            .audioCodec('libmp3lame')
            .audioBitrate('192k')
            .format('mp3')
            .on('end', () => resolve())
            .on('error', (err) => reject(err))
            .save(outputPath);
        });
      } catch (error) {
        throw new BadRequestException(
          `Failed to trim audio. Ensure ffmpeg is available on the server or set FFMPEG_PATH. ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const trimmedBuffer = await fs.readFile(outputPath);
      if (!trimmedBuffer.length) {
        throw new BadRequestException('Trimmed audio file is empty');
      }

      const storagePath = `${song.artist_id}/trimmed/${song.id}-${Date.now()}.mp3`;
      let trimmedUrl: string;
      try {
        trimmedUrl = await uploadStoredObject(
          'songs',
          storagePath,
          trimmedBuffer,
          'audio/mpeg',
        );
      } catch (uploadError) {
        throw new BadRequestException(
          `Failed to upload trimmed file: ${
            uploadError instanceof Error ? uploadError.message : uploadError
          }`,
        );
      }

      const newDurationSeconds = Math.ceil(duration);
      const { data: updatedSong, error: updateError } = await supabase
        .from('songs')
        .update({
          audio_url: trimmedUrl,
          duration_seconds: newDurationSeconds,
          file_size_bytes: trimmedBuffer.length,
          updated_at: new Date().toISOString(),
        })
        .eq('id', songId)
        .select('*')
        .single();

      if (updateError) {
        throw new BadRequestException(
          `Failed to update song after trim: ${updateError.message}`,
        );
      }

      this.logger.log(
        `Trimmed song ${songId} (${startSeconds}-${endSeconds}s) and saved ${storagePath}`,
      );

      return {
        song: updatedSong,
        trim: {
          startSeconds,
          endSeconds,
          durationSeconds: newDurationSeconds,
          storagePath,
        },
      };
    } finally {
      // Best-effort cleanup of local temp files.
      await Promise.allSettled([fs.unlink(inputPath), fs.unlink(outputPath)]);
    }
  }

  /**
   * Delete a song (admin). Removes DB record and storage files.
   */
  async deleteSong(songId: string) {
    const supabase = getSupabaseClient();

    const { data: song, error: fetchError } = await supabase
      .from('songs')
      .select('id, audio_url, artwork_url')
      .eq('id', songId)
      .single();

    if (fetchError || !song) {
      throw new NotFoundException('Song not found');
    }

    if (song.audio_url) {
      await this.deleteFromStorage('songs', song.audio_url);
    }
    if (song.artwork_url) {
      await this.deleteFromStorage('artwork', song.artwork_url);
    }

    // Preserve unique "Ears Reached" before listener rows are removed below.
    await this.archiveEarsForSong(songId);

    // Best-effort cleanup for environments where FK cascades may be missing.
    // Keep this resilient to missing tables/columns across different deployments.
    await this.safeDeleteBySongId('likes', songId);
    await this.safeDeleteBySongId('plays', songId);
    await this.safeDeleteBySongId('leaderboard_likes', songId);
    await this.safeDeleteBySongId('song_profile_listens', songId);
    await this.safeDeleteBySongId('prospector_sessions', songId);
    await this.safeDeleteBySongId('prospector_refinements', songId);
    await this.safeDeleteBySongId('prospector_surveys', songId);
    await this.safeDeleteBySongId('radio_listener_presence', songId);
    await this.safeDeleteBySongId('weekly_votes', songId);
    await this.safeDeleteBySongId('spotlight_listens', songId);
    await this.safeDeleteBySongId('daily_diamonds', songId);
    await this.safeDeleteBySongId('song_catalyst_credits', songId);
    await this.safeDeleteBySongId('credit_allocations', songId);
    await this.safeDeleteBySongId('discover_swipes', songId);
    await this.safeDeleteBySongId('discover_song_likes', songId);
    await this.safeDeleteBySongId('refinery_comments', songId);

    // Some tables store prefixed stack song IDs as text.
    await this.safeDeleteBySongVariants('rotation_queue', 'song_id', songId);

    // For SET NULL style relations, null out references where present.
    await this.safeNullSongId('chat_messages', songId);
    await this.safeNullSongId('play_decision_log', songId);
    await this.safeNullSongId('station_events', songId);
    await this.safeNullSongId('transactions', songId);
    await this.safeNullSongId('artist_spotlight', songId);
    await this.safeNullSongId('weekly_winners', songId);

    const { error: deleteError } = await supabase
      .from('songs')
      .delete()
      .eq('id', songId);

    if (deleteError) {
      throw new BadRequestException(
        `Failed to delete song: ${deleteError.message}`,
      );
    }

    this.logger.log(`Deleted song ${songId}`);
  }

  async getSwipeCards(filters?: {
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(filters?.limit ?? 200, 1), 500);
    const offset = Math.max(filters?.offset ?? 0, 0);
    const search = (filters?.search ?? '').trim();

    let query = supabase
      .from('songs')
      .select(
        'id, title, artist_id, artist_name, status, duration_seconds, audio_url, discover_enabled, discover_clip_url, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_clip_duration_seconds, created_at, updated_at',
        { count: 'exact' },
      )
      .not('discover_clip_url', 'is', null)
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (search) {
      query = query.or(`title.ilike.%${search}%,artist_name.ilike.%${search}%`);
    }

    const { data, error, count } = await query;
    if (error) {
      throw new BadRequestException(
        `Failed to load discover swipe cards: ${error.message}`,
      );
    }

    const rows = (data || []) as Array<{
      id: string;
      title: string;
      artist_id: string;
      artist_name: string;
      status: string | null;
      duration_seconds: number | null;
      audio_url: string | null;
      discover_enabled: boolean | null;
      discover_clip_url: string | null;
      discover_background_url: string | null;
      discover_clip_start_seconds: number | null;
      discover_clip_end_seconds: number | null;
      discover_clip_duration_seconds: number | null;
      created_at: string | null;
      updated_at: string | null;
    }>;
    const artistIds = [...new Set(rows.map((row) => row.artist_id))];
    let users: Array<{ id: string; display_name: string | null }> = [];
    if (artistIds.length) {
      const { data: fetchedUsers } = await supabase
        .from('users')
        .select('id, display_name')
        .in('id', artistIds);
      users = (fetchedUsers || []) as Array<{
        id: string;
        display_name: string | null;
      }>;
    }
    const artistNameById = new Map(users.map((u) => [u.id, u.display_name]));

    return {
      items: await Promise.all(
        rows.map(async (row) => ({
          songId: row.id,
          title: row.title,
          artistId: row.artist_id,
          artistName: row.artist_name,
          artistDisplayName: artistNameById.get(row.artist_id) ?? null,
          status: row.status ?? null,
          durationSeconds: row.duration_seconds,
          audioUrl: (await signSongAudioUrl(row.audio_url ?? null)) ?? null,
          discoverEnabled: row.discover_enabled === true,
          clipUrl:
            (await signSongAudioUrl(row.discover_clip_url ?? null)) ?? null,
          backgroundUrl: row.discover_background_url,
          clipStartSeconds: row.discover_clip_start_seconds,
          clipEndSeconds: row.discover_clip_end_seconds,
          clipDurationSeconds: row.discover_clip_duration_seconds,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        })),
      ),
      total: count ?? rows.length,
    };
  }

  async deleteSwipeClip(songId: string) {
    const supabase = getSupabaseClient();
    const { data: song, error: songError } = await supabase
      .from('songs')
      .select(
        'id, audio_url, discover_clip_url, discover_enabled, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_clip_duration_seconds',
      )
      .eq('id', songId)
      .single();

    if (songError || !song) {
      throw new NotFoundException('Song not found');
    }

    const clipUrl = (song as { discover_clip_url?: string | null })
      .discover_clip_url;
    if (!clipUrl) {
      throw new BadRequestException('Song has no discover clip to delete');
    }

    const sourceAudioUrl = (song as { audio_url?: string | null }).audio_url;
    if (clipUrl && (!sourceAudioUrl || clipUrl !== sourceAudioUrl)) {
      await this.deleteFromStorage('songs', clipUrl);
    }

    const updatePayload: Record<string, unknown> = {
      discover_enabled: false,
      discover_clip_url: null,
      discover_background_url: null,
      discover_clip_start_seconds: null,
      discover_clip_end_seconds: null,
      discover_clip_duration_seconds: null,
      updated_at: new Date().toISOString(),
    };

    const { error: updateError } = await supabase
      .from('songs')
      .update(updatePayload)
      .eq('id', songId);

    if (updateError) {
      throw new BadRequestException(
        `Failed to delete discover clip: ${updateError.message}`,
      );
    }

    this.logger.log(`Deleted discover clip for song ${songId}`);
    return { deleted: true };
  }

  private isMissingRelationError(error: unknown): boolean {
    const maybe = error as { code?: string; message?: string } | null;
    const msg = (maybe?.message ?? '').toLowerCase();
    if (maybe?.code === '42P01') return true;
    if (maybe?.code === '42703') return true;
    if (maybe?.code === 'PGRST204') return true;
    return msg.includes('does not exist') || msg.includes('schema cache');
  }

  private async safeDeleteBySongId(
    table: string,
    songId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase.from(table).delete().eq('song_id', songId);
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Cleanup delete failed for ${table}: ${error.message}`);
    }
  }

  /**
   * Preserve the unique "Ears Reached" count before a song's listener rows are
   * removed. Best-effort: never block a deletion if archiving fails.
   */
  private async archiveEarsForSong(songId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase.rpc('archive_song_ears', {
      p_song_id: songId,
    });
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Ears archive failed for song ${songId}: ${error.message}`);
    }
  }

  private async archiveEarsForArtist(artistId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase.rpc('archive_artist_ears', {
      p_artist_id: artistId,
    });
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(
        `Ears archive failed for artist ${artistId}: ${error.message}`,
      );
    }
  }

  /**
   * Preserve a listener's own "Ears Reached" before their account (and its
   * prospector_sessions) is deleted. No-op if they never listened on radio.
   */
  private async archiveEarForUser(userId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase.rpc('archive_user_ear', {
      p_user_id: userId,
    });
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Ears archive failed for user ${userId}: ${error.message}`);
    }
  }

  private async safeDeleteBySongVariants(
    table: string,
    column: string,
    songId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const variants = [songId, `song:${songId}`, `admin:${songId}`];
    const { error } = await supabase.from(table).delete().in(column, variants);
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Cleanup delete failed for ${table}: ${error.message}`);
    }
  }

  private async safeNullSongId(table: string, songId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from(table)
      .update({ song_id: null })
      .eq('song_id', songId);
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Cleanup nullify failed for ${table}: ${error.message}`);
    }
  }

  /**
   * Get a single user's profile by ID.
   */
  async getUserProfile(userId: string) {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('users')
      .select(
        'id, email, display_name, role, avatar_url, created_at, updated_at, is_banned, banned_at, ban_reason, is_shadow_banned',
      )
      .eq('id', userId)
      .single();

    if (error || !data) {
      throw new NotFoundException('User not found');
    }

    const { data: songs, error: songsError } = await supabase
      .from('songs')
      .select(
        'id, title, artist_name, status, play_count, like_count, artwork_url, created_at',
      )
      .eq('artist_id', userId)
      .order('created_at', { ascending: false });

    if (songsError) {
      throw new BadRequestException(
        `Failed to load user songs: ${songsError.message}`,
      );
    }

    const songList = songs || [];
    const songIds = songList.map((song) => song.id as string);

    let totalListenCount = 0;
    let earsReached = 0;
    const listenCountBySongId = new Map<string, number>();

    if (songIds.length > 0) {
      try {
        const [{ data: listens }, { data: ears }, { data: songListens }] =
          await Promise.all([
            supabase.rpc('get_artist_listen_count', { p_artist_id: userId }),
            supabase.rpc('get_artist_ears_reached', { p_artist_id: userId }),
            supabase.rpc('get_song_listen_count', { p_song_ids: songIds }),
          ]);
        if (listens != null) {
          totalListenCount = Math.max(0, Number(listens) || 0);
        }
        if (ears != null) {
          earsReached = Math.max(0, Number(ears) || 0);
        }
        for (const row of (songListens ?? []) as Array<{
          song_id: string;
          listens: number | string | null;
        }>) {
          if (!row?.song_id) continue;
          listenCountBySongId.set(
            row.song_id,
            Math.max(0, Number(row.listens) || 0),
          );
        }
      } catch {
        // RPCs may be unavailable in some environments.
      }
    }

    const songsWithListenCounts = songList.map((song) => ({
      ...song,
      listen_count: listenCountBySongId.get(song.id) ?? 0,
    }));
    const totalLikes = songList.reduce(
      (sum, song) => sum + (song.like_count || 0),
      0,
    );
    const totalPlays = songList.reduce(
      (sum, song) => sum + (song.play_count || 0),
      0,
    );
    if (totalListenCount === 0) {
      totalListenCount = songsWithListenCounts.reduce(
        (sum, song) => sum + (song.listen_count || 0),
        0,
      );
    } else {
      totalListenCount = Math.max(
        totalListenCount,
        songsWithListenCounts.reduce(
          (sum, song) => sum + (song.listen_count || 0),
          0,
        ),
      );
    }

    return {
      user: data,
      songs: songsWithListenCounts,
      totalLikes,
      totalPlays,
      totalListenCount,
      earsReached,
    };
  }

  // ========== Radios (stations) – used for fallback multi-select, state-scoped ==========

  /** Radios/stations (id, state, label). Match web/src/data/station-map.ts TOWERS for consistency. */
  getRadios(
    stateCode?: string,
  ): { id: string; state: string; label: string }[] {
    const radios = [
      { id: 'us-rap', state: 'US', label: 'New School Rap Radio' },
      { id: 'us-old-school-rap', state: 'US', label: 'Old School Rap Radio' },
      { id: 'us-rap-clean', state: 'US', label: 'Clean Rap Radio' },
      { id: 'us-ready-now-rap', state: 'US', label: 'Ready Now Radio' },
      { id: 'us-hip-hop', state: 'US', label: 'Hip Hop' },
      { id: 'us-country', state: 'US', label: 'Country' },
      { id: 'us-rock', state: 'US', label: 'Rock' },
      { id: 'us-metal', state: 'US', label: 'Metal Radio' },
      { id: 'us-pop', state: 'US', label: 'Pop' },
      { id: 'us-kids-friendly', state: 'US', label: 'Kids Friendly Radio' },
      { id: 'us-testing-grounds', state: 'US', label: 'Testing Grounds Radio' },
      { id: 'us-rideshare', state: 'US', label: 'Rideshare Radio' },
      { id: 'us-edm', state: 'US', label: 'EDM' },
      { id: 'us-rnb', state: 'US', label: 'R&B' },
      { id: 'us-podcasts', state: 'US', label: 'Podcasts' },
      { id: 'us-spoken-word', state: 'US', label: 'Spoken Word' },
      { id: 'us-comedian', state: 'US', label: 'Comedian' },
      { id: 'us-gospel', state: 'US', label: 'Gospel' },
      { id: 'us-classical', state: 'US', label: 'Classical Radio' },
      { id: 'us-emo', state: 'US', label: 'Emo Radio' },
      { id: 'us-ai-created', state: 'US', label: 'AI Created Radio' },
      { id: 'us-beats', state: 'US', label: 'Beats Radio' },
      { id: 'us-freestyle', state: 'US', label: 'Freestyle Radio' },
      { id: 'us-instrumental', state: 'US', label: 'Instrumental Radio' },
      { id: 'us-lofi', state: 'US', label: 'Lo-Fi Radio' },
      { id: 'us-jazz', state: 'US', label: 'Jazz Radio' },
      { id: 'us-audiobook', state: 'US', label: 'Audiobook Radio' },
      { id: 'us-spanish', state: 'US', label: 'Spanish Radio' },
      { id: 'us-afrobeats', state: 'US', label: 'Afro-Beats Radio' },
      { id: 'us-dj-mixes', state: 'US', label: 'DJ Mixes Radio' },
      { id: 'default', state: 'US', label: 'Default' },
    ];
    if (stateCode?.trim()) {
      return radios.filter((r) => r.state === stateCode.trim());
    }
    return radios;
  }

  // ========== Fallback Playlist Management ==========

  /** All fallback rows grouped by (title, artist_name, audio_url); each group has radio_ids[]. */
  async getFallbackSongsGrouped(): Promise<
    {
      id: string;
      title: string;
      artist_name: string;
      audio_url: string;
      artwork_url: string | null;
      duration_seconds: number;
      is_active: boolean;
      created_at: string;
      radio_ids: string[];
    }[]
  > {
    const supabase = getSupabaseClient();
    const { data: rows, error } = await supabase
      .from('admin_fallback_songs')
      .select(
        'id, title, artist_name, audio_url, artwork_url, duration_seconds, is_active, created_at, radio_id',
      )
      .order('created_at', { ascending: false });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch fallback songs: ${error.message}`,
      );
    }

    const key = (r: {
      title: string;
      artist_name: string;
      audio_url: string;
    }) => `${r.title}|${r.artist_name}|${r.audio_url}`;
    const groups = new Map<
      string,
      {
        id: string;
        title: string;
        artist_name: string;
        audio_url: string;
        artwork_url: string | null;
        duration_seconds: number;
        is_active: boolean;
        created_at: string;
        radio_ids: string[];
      }
    >();
    for (const r of rows || []) {
      const k = key(r);
      if (!groups.has(k)) {
        groups.set(k, {
          id: r.id,
          title: r.title,
          artist_name: r.artist_name,
          audio_url: r.audio_url,
          artwork_url: r.artwork_url ?? null,
          duration_seconds: r.duration_seconds ?? 180,
          is_active: r.is_active ?? true,
          created_at: r.created_at,
          radio_ids: [],
        });
      }
      const g = groups.get(k)!;
      if (!g.radio_ids.includes(r.radio_id)) {
        g.radio_ids.push(r.radio_id);
      }
    }
    return Array.from(groups.values());
  }

  /** Set which radios a fallback song (group) is on. Replaces all rows for that content with one row per radio. */
  async setFallbackSongRadios(representativeRowId: string, radioIds: string[]) {
    const supabase = getSupabaseClient();
    const { data: row, error: fetchError } = await supabase
      .from('admin_fallback_songs')
      .select(
        'id, title, artist_name, audio_url, artwork_url, duration_seconds, is_active',
      )
      .eq('id', representativeRowId)
      .single();

    if (fetchError || !row) {
      throw new NotFoundException('Fallback song not found');
    }

    const contentKey = `${row.title}|${row.artist_name}|${row.audio_url}`;
    const { data: existing } = await supabase
      .from('admin_fallback_songs')
      .select('id')
      .eq('title', row.title)
      .eq('artist_name', row.artist_name)
      .eq('audio_url', row.audio_url);

    const idsToDelete = (existing || []).map((r) => r.id);
    if (idsToDelete.length > 0) {
      const { error: delError } = await supabase
        .from('admin_fallback_songs')
        .delete()
        .in('id', idsToDelete);
      if (delError) {
        throw new BadRequestException(
          `Failed to update radios: ${delError.message}`,
        );
      }
    }

    const distinctRadios = [...new Set(radioIds.filter((id) => id?.trim()))];
    if (distinctRadios.length === 0) {
      return { updated: true, radio_ids: [] };
    }

    const inserts = distinctRadios.map((radio_id) => ({
      radio_id,
      title: row.title,
      artist_name: row.artist_name,
      audio_url: row.audio_url,
      artwork_url: row.artwork_url ?? null,
      duration_seconds: row.duration_seconds ?? 180,
      is_active: row.is_active ?? true,
    }));
    const { error: insertError } = await supabase
      .from('admin_fallback_songs')
      .insert(inserts);
    if (insertError) {
      throw new BadRequestException(
        `Failed to set radios: ${insertError.message}`,
      );
    }
    return { updated: true, radio_ids: distinctRadios };
  }

  /** Update is_active for all rows that share the same content as the given row (all radios). */
  async updateFallbackSongGroup(
    representativeRowId: string,
    dto: { isActive?: boolean },
  ) {
    const supabase = getSupabaseClient();
    const { data: row, error: fetchError } = await supabase
      .from('admin_fallback_songs')
      .select('id, title, artist_name, audio_url')
      .eq('id', representativeRowId)
      .single();
    if (fetchError || !row) {
      throw new NotFoundException('Fallback song not found');
    }
    const updatePayload: { is_active?: boolean; updated_at: string } = {
      updated_at: new Date().toISOString(),
    };
    if (dto.isActive !== undefined) updatePayload.is_active = dto.isActive;
    const { error: updateError } = await supabase
      .from('admin_fallback_songs')
      .update(updatePayload)
      .eq('title', row.title)
      .eq('artist_name', row.artist_name)
      .eq('audio_url', row.audio_url);
    if (updateError) {
      throw new BadRequestException(
        `Failed to update fallback song: ${updateError.message}`,
      );
    }
    return { updated: true };
  }

  /** Delete all rows that share the same content (remove song from all radios). */
  async deleteFallbackSongGroup(representativeRowId: string) {
    const supabase = getSupabaseClient();
    const { data: row, error: fetchError } = await supabase
      .from('admin_fallback_songs')
      .select('id, title, artist_name, audio_url')
      .eq('id', representativeRowId)
      .single();
    if (fetchError || !row) {
      throw new NotFoundException('Fallback song not found');
    }
    const { error: delError } = await supabase
      .from('admin_fallback_songs')
      .delete()
      .eq('title', row.title)
      .eq('artist_name', row.artist_name)
      .eq('audio_url', row.audio_url);
    if (delError) {
      throw new BadRequestException(
        `Failed to delete fallback song: ${delError.message}`,
      );
    }
    return { deleted: true };
  }

  async getFallbackSongs(radioId: string = 'default') {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('admin_fallback_songs')
      .select('*')
      .eq('radio_id', radioId)
      .order('created_at', { ascending: false });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch fallback songs: ${error.message}`,
      );
    }

    return data;
  }

  async addFallbackSong(
    dto: {
      title: string;
      artistName: string;
      audioUrl: string;
      artworkUrl?: string;
      durationSeconds?: number;
    },
    radioId: string = 'default',
  ) {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('admin_fallback_songs')
      .insert({
        radio_id: radioId,
        title: dto.title,
        artist_name: dto.artistName,
        audio_url: dto.audioUrl,
        artwork_url: dto.artworkUrl,
        duration_seconds: dto.durationSeconds || 180,
        is_active: true,
      })
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to add fallback song: ${error.message}`,
      );
    }

    this.radioService.clearEmptyStationCache(radioId);
    return data;
  }

  /**
   * Add a fallback song from uploaded file paths (storage paths → public URLs).
   */
  async addFallbackSongFromUpload(
    adminId: string,
    dto: {
      title: string;
      artistName: string;
      audioPath: string;
      artworkPath?: string;
      durationSeconds?: number;
    },
    radioId: string = 'default',
  ) {
    const supabase = getSupabaseClient();

    const { data: audioUrlData } = supabase.storage
      .from('songs')
      .getPublicUrl(dto.audioPath);
    const audioUrl = audioUrlData.publicUrl;

    let artworkUrl: string | undefined;
    if (dto.artworkPath) {
      const { data: artworkUrlData } = supabase.storage
        .from('artwork')
        .getPublicUrl(dto.artworkPath);
      artworkUrl = artworkUrlData.publicUrl;
    }

    const { data, error } = await supabase
      .from('admin_fallback_songs')
      .insert({
        radio_id: radioId,
        title: dto.title,
        artist_name: dto.artistName,
        audio_url: audioUrl,
        artwork_url: artworkUrl,
        duration_seconds: dto.durationSeconds ?? 180,
        is_active: true,
      })
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to add fallback song from upload: ${error.message}`,
      );
    }

    this.radioService.clearEmptyStationCache(radioId);
    return data;
  }

  /**
   * Add a fallback song by copying an existing approved song.
   */
  async addFallbackSongFromSong(songId: string, radioId: string = 'default') {
    const supabase = getSupabaseClient();

    const { data: song, error: fetchError } = await supabase
      .from('songs')
      .select(
        'id, title, audio_url, artwork_url, duration_seconds, artist_id, users:artist_id(display_name)',
      )
      .eq('id', songId)
      .eq('status', 'approved')
      .single();

    if (fetchError || !song) {
      throw new NotFoundException('Song not found or not approved');
    }

    const artistName = (song.users as any)?.display_name ?? 'Unknown Artist';

    const { data, error } = await supabase
      .from('admin_fallback_songs')
      .insert({
        radio_id: radioId,
        title: song.title,
        artist_name: artistName,
        audio_url: song.audio_url,
        artwork_url: song.artwork_url ?? undefined,
        duration_seconds: song.duration_seconds ?? 180,
        is_active: true,
      })
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to add fallback song from song: ${error.message}`,
      );
    }

    this.radioService.clearEmptyStationCache(radioId);
    return data;
  }

  async updateFallbackSong(
    songId: string,
    dto: { isActive?: boolean },
    radioId: string = 'default',
  ) {
    const supabase = getSupabaseClient();

    const updateData: any = { updated_at: new Date().toISOString() };
    if (dto.isActive !== undefined) {
      updateData.is_active = dto.isActive;
    }

    const { data, error } = await supabase
      .from('admin_fallback_songs')
      .update(updateData)
      .eq('id', songId)
      .eq('radio_id', radioId)
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to update fallback song: ${error.message}`,
      );
    }

    return data;
  }

  async deleteFallbackSong(songId: string, radioId: string = 'default') {
    const supabase = getSupabaseClient();

    const { error } = await supabase
      .from('admin_fallback_songs')
      .delete()
      .eq('id', songId)
      .eq('radio_id', radioId);

    if (error) {
      throw new BadRequestException(
        `Failed to delete fallback song: ${error.message}`,
      );
    }

    return { deleted: true };
  }

  /**
   * Completed song purchases the platform collected on the artist's behalf
   * (payout_status = 'pending'), grouped per artist with totals owed. Send
   * these with Stripe once the artist's Connect account can receive funds.
   */
  async getPendingPayouts() {
    const supabase = getSupabaseClient();

    const { data: rows, error } = await supabase
      .from('song_purchases')
      .select(
        `id, artist_id, song_id, amount_cents, platform_fee_cents,
         artist_amount_cents, currency, status, payout_status, created_at,
         songs(title),
         users!song_purchases_artist_id_fkey(display_name, email)`,
      )
      .eq('payout_status', 'pending')
      .eq('status', 'completed')
      .order('created_at', { ascending: false });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch pending payouts: ${error.message}`,
      );
    }

    type Row = {
      id: string;
      artist_id: string | null;
      song_id: string | null;
      amount_cents: number | null;
      artist_amount_cents: number | null;
      currency: string | null;
      created_at: string;
      songs?: { title?: string | null } | null;
      users?: { display_name?: string | null; email?: string | null } | null;
    };

    const byArtist = new Map<
      string,
      {
        artistId: string;
        artistName: string;
        artistEmail: string | null;
        currency: string;
        owedCents: number;
        grossCents: number;
        purchaseCount: number;
        purchases: Array<{
          id: string;
          songId: string | null;
          songTitle: string;
          amountCents: number;
          artistAmountCents: number;
          createdAt: string;
        }>;
      }
    >();

    for (const raw of (rows ?? []) as Row[]) {
      const artistId = raw.artist_id ?? 'unknown';
      const entry = byArtist.get(artistId) ?? {
        artistId,
        artistName: raw.users?.display_name ?? 'Unknown artist',
        artistEmail: raw.users?.email ?? null,
        currency: (raw.currency ?? 'usd').toUpperCase(),
        owedCents: 0,
        grossCents: 0,
        purchaseCount: 0,
        purchases: [],
      };
      entry.owedCents += raw.artist_amount_cents ?? 0;
      entry.grossCents += raw.amount_cents ?? 0;
      entry.purchaseCount += 1;
      entry.purchases.push({
        id: raw.id,
        songId: raw.song_id,
        songTitle: raw.songs?.title ?? 'Unknown song',
        amountCents: raw.amount_cents ?? 0,
        artistAmountCents: raw.artist_amount_cents ?? 0,
        createdAt: raw.created_at,
      });
      byArtist.set(artistId, entry);
    }

    const artists = Array.from(byArtist.values()).sort(
      (a, b) => b.owedCents - a.owedCents,
    );
    const totalOwedCents = artists.reduce((sum, a) => sum + a.owedCents, 0);
    const totalGrossCents = artists.reduce((sum, a) => sum + a.grossCents, 0);

    return {
      totalOwedCents,
      totalGrossCents,
      artistCount: artists.length,
      purchaseCount: (rows ?? []).length,
      artists,
    };
  }

  /**
   * Exact row count for a table, optionally filtered to one column value.
   * `head: true` skips the row payload so only the count comes back.
   */
  private async countRows(
    label: string,
    table: string,
    filter?: { column: string; value: string },
  ): Promise<number> {
    const supabase = getSupabaseClient();
    let query = supabase
      .from(table)
      .select('*', { count: 'exact', head: true });
    if (filter) query = query.eq(filter.column, filter.value);
    const { count, error } = await query;
    if (error) {
      throw new BadRequestException(
        `Failed to fetch ${label} analytics: ${error.message}`,
      );
    }
    return count ?? 0;
  }

  /**
   * Radio reach totals. These RPCs are not deployed in every environment, so
   * a failure degrades to zero rather than failing the whole dashboard.
   */
  private async getRadioReach() {
    try {
      const supabase = getSupabaseClient();
      const [{ data: listens }, { data: ears }] = await Promise.all([
        supabase.rpc('get_radio_listen_count'),
        supabase.rpc('get_radio_ears_reached'),
      ]);
      return {
        totalListenCount: Math.max(0, Number(listens) || 0),
        earsReached: Math.max(0, Number(ears) || 0),
      };
    } catch {
      return { totalListenCount: 0, earsReached: 0 };
    }
  }

  async getAnalytics() {
    // Each count is its own round trip to Postgres and none of them depend on
    // one another, so they go out together. Awaited in sequence these were the
    // slowest part of the admin dashboard's first paint.
    const [
      totalUsers,
      totalArtists,
      totalListeners,
      totalSongs,
      pendingSongs,
      approvedSongs,
      totalPlays,
      totalLikes,
      reach,
    ] = await Promise.all([
      this.countRows('user', 'users'),
      this.countRows('artist', 'users', { column: 'role', value: 'artist' }),
      this.countRows('listener', 'users', {
        column: 'role',
        value: 'listener',
      }),
      this.countRows('song', 'songs'),
      this.countRows('pending song', 'songs', {
        column: 'status',
        value: 'pending',
      }),
      this.countRows('approved song', 'songs', {
        column: 'status',
        value: 'approved',
      }),
      this.countRows('play', 'plays'),
      this.countRows('likes', 'likes'),
      this.getRadioReach(),
    ]);

    return {
      totalUsers,
      totalArtists,
      totalListeners,
      totalSongs,
      pendingSongs,
      approvedSongs,
      totalPlays,
      totalListenCount: reach.totalListenCount,
      earsReached: reach.earsReached,
      totalLikes,
    };
  }

  async getAllUsers(filters: {
    role?: string;
    search?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    limit?: number;
    offset?: number;
  }) {
    const supabase = getSupabaseClient();

    let query = supabase
      .from('users')
      .select(
        'id, email, display_name, role, avatar_url, created_at, is_banned, is_shadow_banned',
      );

    if (filters.role && filters.role !== 'all') {
      query = query.eq('role', filters.role);
    }

    // Search by display name or email
    if (filters.search && filters.search.trim()) {
      query = query.or(
        `display_name.ilike.%${filters.search.trim()}%,email.ilike.%${filters.search.trim()}%`,
      );
    }

    // Sorting
    const sortBy = filters.sortBy || 'created_at';
    const sortOrder = filters.sortOrder || 'desc';
    const ascending = sortOrder === 'asc';

    // Map frontend sort keys to database columns
    const sortColumnMap: Record<string, string> = {
      name: 'display_name',
      email: 'email',
      role: 'role',
      created_at: 'created_at',
    };
    const sortColumn = sortColumnMap[sortBy] || 'created_at';

    query = query.order(sortColumn, { ascending });

    if (filters.limit) {
      query = query.limit(filters.limit);
    }

    if (filters.offset) {
      query = query.range(
        filters.offset,
        filters.offset + (filters.limit || 50) - 1,
      );
    }

    const { data, error } = await query;

    if (error) {
      throw new BadRequestException(`Failed to fetch users: ${error.message}`);
    }

    const rows = data ?? [];
    const userIds = rows.map((u) => u.id as string).filter(Boolean);
    const canStreamById = new Map<string, { canStream: boolean; streamingApprovedAt: string | null }>();
    if (userIds.length) {
      const { data: profiles } = await supabase
        .from('artist_live_profiles')
        .select('user_id, streaming_approved_at, streaming_rejected_at')
        .in('user_id', userIds);
      for (const profile of profiles ?? []) {
        const approvedAt = (profile.streaming_approved_at as string | null) ?? null;
        const rejectedAt = profile.streaming_rejected_at;
        canStreamById.set(profile.user_id as string, {
          canStream: Boolean(approvedAt) && !rejectedAt,
          streamingApprovedAt: approvedAt,
        });
      }
    }

    return rows.map((user) => {
      const stream = canStreamById.get(user.id as string);
      const isAdmin = user.role === 'admin';
      return {
        ...user,
        canStream: isAdmin || stream?.canStream === true,
        streamingApprovedAt: stream?.streamingApprovedAt ?? null,
      };
    });
  }

  async updateUserRole(
    userId: string,
    role:
      | 'listener'
      | 'artist'
      | 'admin'
      | 'service_provider'
      | 'dj'
      | 'musician',
  ) {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('users')
      .update({ role, updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to update user role: ${error.message}`,
      );
    }

    if (
      role === 'artist' ||
      role === 'service_provider' ||
      role === 'dj' ||
      role === 'musician'
    ) {
      await ensureWelcomePlacements(userId);
    }

    return data;
  }

  // ========== User Ban Management ==========

  /**
   * Hard ban a user: revoke Firebase tokens, set ban flag, optionally delete data.
   * Use for ToS violators - fully locks them out.
   */
  async hardBanUser(
    userId: string,
    adminId: string,
    reason: string,
    deleteUserData: boolean = false,
  ): Promise<BanResult> {
    const supabase = getSupabaseClient();

    // 1. Get the user's Firebase UID
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id, firebase_uid, email, display_name')
      .eq('id', userId)
      .single();

    if (userError || !user) {
      throw new NotFoundException('User not found');
    }

    // 2. Set ban flags in database
    const { error: banError } = await supabase
      .from('users')
      .update({
        is_banned: true,
        banned_at: new Date().toISOString(),
        ban_reason: reason,
        banned_by: adminId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);

    if (banError) {
      throw new BadRequestException(`Failed to ban user: ${banError.message}`);
    }

    // 3. Revoke all Firebase refresh tokens (forces logout everywhere)
    let tokenRevoked = false;
    if (user.firebase_uid) {
      try {
        const auth = getFirebaseAuth();
        await auth.revokeRefreshTokens(user.firebase_uid);
        tokenRevoked = true;
        this.logger.log(
          `Revoked refresh tokens for user ${userId} (Firebase: ${user.firebase_uid})`,
        );
      } catch (firebaseError) {
        this.logger.error(
          `Failed to revoke Firebase tokens: ${firebaseError.message}`,
        );
      }
    }

    // 4. Delete FCM push tokens (stop notifications)
    await supabase.from('push_tokens').delete().eq('user_id', userId);

    // 5. Optionally delete user data (songs, likes, etc.) while preserving credentials
    if (deleteUserData) {
      // Preserve unique "Ears Reached" before this artist's songs are removed.
      await this.archiveEarsForArtist(userId);
      // Delete user's songs
      await supabase.from('songs').delete().eq('artist_id', userId);
      // Delete user's likes
      await supabase.from('likes').delete().eq('user_id', userId);
      // Delete user's notifications
      await supabase.from('notifications').delete().eq('user_id', userId);
      // Delete user's chat messages (soft delete - mark as deleted)
      await supabase
        .from('chat_messages')
        .update({ deleted_at: new Date().toISOString() })
        .eq('user_id', userId);

      this.logger.log(`Deleted data for banned user ${userId}`);
    }

    this.logger.log(`Hard banned user ${userId}. Reason: ${reason}`);

    return {
      success: true,
      userId,
      banType: 'hard',
      tokenRevoked,
    };
  }

  /**
   * Shadow ban a user: user thinks they're active but no one sees their messages.
   * Use for chat trolls - reduces Alt Account creation.
   */
  async shadowBanUser(
    userId: string,
    adminId: string,
    reason: string,
  ): Promise<BanResult> {
    const supabase = getSupabaseClient();

    const { error } = await supabase
      .from('users')
      .update({
        is_shadow_banned: true,
        shadow_banned_at: new Date().toISOString(),
        shadow_ban_reason: reason,
        shadow_banned_by: adminId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);

    if (error) {
      throw new BadRequestException(
        `Failed to shadow ban user: ${error.message}`,
      );
    }

    this.logger.log(`Shadow banned user ${userId}. Reason: ${reason}`);

    return {
      success: true,
      userId,
      banType: 'shadow',
      tokenRevoked: false,
    };
  }

  /**
   * Restore a banned user's access.
   */
  async restoreUser(
    userId: string,
  ): Promise<{ success: boolean; userId: string }> {
    const supabase = getSupabaseClient();

    const { error } = await supabase
      .from('users')
      .update({
        is_banned: false,
        banned_at: null,
        ban_reason: null,
        banned_by: null,
        is_shadow_banned: false,
        shadow_banned_at: null,
        shadow_ban_reason: null,
        shadow_banned_by: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);

    if (error) {
      throw new BadRequestException(`Failed to restore user: ${error.message}`);
    }

    this.logger.log(`Restored user ${userId}`);

    return { success: true, userId };
  }

  /**
   * Delete a user account: remove all user data and Firebase user.
   * User can sign up again after deletion.
   */
  async deleteUserAccount(userId: string) {
    const supabase = getSupabaseClient();
    const auth = getFirebaseAuth();

    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id, firebase_uid')
      .eq('id', userId)
      .single();

    if (userError || !user) {
      throw new NotFoundException('User not found');
    }

    await this.cancelStripeSubscriptions(userId);
    const { data: appleRow } = await supabase
      .from('users')
      .select('apple_authorization_code')
      .eq('id', userId)
      .maybeSingle();
    await revokeAppleAuthorizationCode(
      appleRow?.apple_authorization_code as string | null | undefined,
    );

    // Delete user's songs (and storage)
    const { data: songs } = await supabase
      .from('songs')
      .select('id, audio_url, artwork_url')
      .eq('artist_id', userId);
    if (songs?.length) {
      for (const song of songs) {
        if (song.audio_url)
          await this.deleteFromStorage('songs', song.audio_url);
        if (song.artwork_url)
          await this.deleteFromStorage('artwork', song.artwork_url);
      }
    }
    // Preserve unique "Ears Reached" before this artist's songs are removed.
    await this.archiveEarsForArtist(userId);
    await supabase.from('songs').delete().eq('artist_id', userId);

    await supabase.from('likes').delete().eq('user_id', userId);
    await supabase.from('notifications').delete().eq('user_id', userId);
    await supabase.from('push_tokens').delete().eq('user_id', userId);
    await supabase
      .from('chat_messages')
      .update({ deleted_at: new Date().toISOString() })
      .eq('user_id', userId);

    if (user.firebase_uid) {
      try {
        await auth.deleteUser(user.firebase_uid);
        this.logger.log(
          `Deleted Firebase user ${user.firebase_uid} for account ${userId}`,
        );
      } catch (firebaseError) {
        this.logger.warn(
          `Firebase deleteUser failed: ${firebaseError.message}`,
        );
      }
    }

    // Preserve this listener's own ear before their sessions cascade away.
    await this.archiveEarForUser(userId);

    const { error: deleteError } = await supabase
      .from('users')
      .delete()
      .eq('id', userId);
    if (deleteError) {
      throw new BadRequestException(
        `Failed to delete user: ${deleteError.message}`,
      );
    }

    this.logger.log(`Deleted user account ${userId}`);
  }

  /** Cancel web subscriptions so a deleted account is not billed again. */
  private async cancelStripeSubscriptions(userId: string) {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    if (!key) return;
    const stripe = new Stripe(key, { apiVersion: '2025-02-24.acacia' });
    const supabase = getSupabaseClient();
    const tables = [
      'pro_radio_subscriptions',
      'pro_network_subscriptions',
      'creator_network_subscriptions',
    ];
    for (const table of tables) {
      const { data, error } = await supabase
        .from(table)
        .select('stripe_subscription_id')
        .eq('user_id', userId);
      if (error || !data) continue;
      for (const row of data) {
        const id = row.stripe_subscription_id as string | null;
        if (!id) continue;
        try {
          await stripe.subscriptions.cancel(id);
        } catch (err) {
          this.logger.warn(
            `Could not cancel Stripe subscription ${id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }
  }

  /**
   * Lifetime ban: delete all artist songs and storage, revoke tokens, keep user record so they cannot re-register.
   */
  async lifetimeBanUser(
    userId: string,
    adminId: string,
    reason: string,
  ): Promise<BanResult> {
    const supabase = getSupabaseClient();
    const auth = getFirebaseAuth();

    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id, firebase_uid')
      .eq('id', userId)
      .single();

    if (userError || !user) {
      throw new NotFoundException('User not found');
    }

    // Delete all artist songs and storage
    const { data: songs } = await supabase
      .from('songs')
      .select('id, audio_url, artwork_url')
      .eq('artist_id', userId);
    if (songs?.length) {
      for (const song of songs) {
        if (song.audio_url)
          await this.deleteFromStorage('songs', song.audio_url);
        if (song.artwork_url)
          await this.deleteFromStorage('artwork', song.artwork_url);
      }
    }
    // Preserve unique "Ears Reached" before this artist's songs are removed.
    await this.archiveEarsForArtist(userId);
    await supabase.from('songs').delete().eq('artist_id', userId);

    await supabase.from('likes').delete().eq('user_id', userId);
    await supabase.from('notifications').delete().eq('user_id', userId);
    await supabase.from('push_tokens').delete().eq('user_id', userId);

    const { error: banError } = await supabase
      .from('users')
      .update({
        is_banned: true,
        banned_at: new Date().toISOString(),
        ban_reason: reason,
        banned_by: adminId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);

    if (banError) {
      throw new BadRequestException(
        `Failed to lifetime ban user: ${banError.message}`,
      );
    }

    let tokenRevoked = false;
    if (user.firebase_uid) {
      try {
        await auth.revokeRefreshTokens(user.firebase_uid);
        tokenRevoked = true;
      } catch (firebaseError) {
        this.logger.warn(`Failed to revoke tokens: ${firebaseError.message}`);
      }
    }

    this.logger.log(`Lifetime banned user ${userId}. Reason: ${reason}`);
    return {
      success: true,
      userId,
      banType: 'hard',
      tokenRevoked,
    };
  }

  /**
   * Extract storage path from public URL and delete the file.
   * URL format: https://xxx.supabase.co/storage/v1/object/public/bucket/path
   */
  private async deleteFromStorage(bucket: string, url: string): Promise<void> {
    try {
      const filePath = storageKeyFromUrl(url, bucket);
      if (!filePath) {
        this.logger.warn(`Could not extract path from URL: ${url}`);
        return;
      }
      await deleteStoredObject(bucket, filePath);
    } catch (error) {
      this.logger.warn(
        `Failed to delete from ${bucket}: ${
          error instanceof Error ? error.message : error
        }`,
      );
    }
  }

  /**
   * Get all banned users (both hard and shadow banned).
   */
  async getBannedUsers(): Promise<any[]> {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('users')
      .select(
        'id, email, display_name, is_banned, banned_at, ban_reason, is_shadow_banned, shadow_banned_at, shadow_ban_reason',
      )
      .or('is_banned.eq.true,is_shadow_banned.eq.true')
      .order('banned_at', { ascending: false, nullsFirst: false });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch banned users: ${error.message}`,
      );
    }

    return data || [];
  }

  // =============================================
  // FREE ROTATION SEARCH (Item 5)
  // =============================================

  /**
   * Search songs by title for free rotation management.
   * Returns songs with eligibility status for free rotation.
   */
  async searchSongsForFreeRotation(query: string, limit = 20): Promise<any[]> {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('songs')
      .select(
        `
        id, title, status, duration_seconds,
        opt_in_free_play, admin_free_rotation, paid_play_count,
        credits_remaining, play_count, like_count,
        artist_id, created_at,
        users!songs_artist_id_fkey(id, display_name, email)
      `,
      )
      .ilike('title', `%${query}%`)
      .eq('status', 'approved')
      .order('title', { ascending: true })
      .limit(limit);

    if (error) {
      throw new BadRequestException(`Failed to search songs: ${error.message}`);
    }

    // Add eligibility status to each song.
    // Free rotation is admin-controlled only (no artist opt-in requirement).
    return (data || []).map((song) => ({
      ...song,
      isEligibleForFreeRotation: song.admin_free_rotation === true,
      eligibilityChecks: {
        hasPaidPlay: true, // currently not required
        artistOptedIn: true, // no longer required
        adminApproved: song.admin_free_rotation === true,
      },
    }));
  }

  /**
   * Search users by name or email.
   */
  async searchUsersForFreeRotation(query: string, limit = 20): Promise<any[]> {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('users')
      .select('id, display_name, email, role, created_at')
      .or(`display_name.ilike.%${query}%,email.ilike.%${query}%`)
      .order('display_name', { ascending: true })
      .limit(limit);

    if (error) {
      throw new BadRequestException(`Failed to search users: ${error.message}`);
    }

    return data || [];
  }

  /**
   * Get songs by a specific user for free rotation management.
   */
  async getUserSongsForFreeRotation(userId: string): Promise<any[]> {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('songs')
      .select(
        `
        id, title, status, duration_seconds,
        opt_in_free_play, admin_free_rotation, paid_play_count,
        credits_remaining, play_count, like_count,
        created_at
      `,
      )
      .eq('artist_id', userId)
      .eq('status', 'approved')
      .order('created_at', { ascending: false });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch user songs: ${error.message}`,
      );
    }

    // Add eligibility status to each song.
    // Free rotation is admin-controlled only (no artist opt-in requirement).
    return (data || []).map((song) => ({
      ...song,
      isEligibleForFreeRotation: song.admin_free_rotation === true,
      eligibilityChecks: {
        hasPaidPlay: true, // currently not required
        artistOptedIn: true, // no longer required
        adminApproved: song.admin_free_rotation === true,
      },
    }));
  }

  /**
   * Toggle free rotation status for a song (admin side).
   */
  async toggleFreeRotation(songId: string, enabled: boolean): Promise<any> {
    const supabase = getSupabaseClient();

    // If enabling, verify song exists.
    if (enabled) {
      const { data: song, error: fetchError } = await supabase
        .from('songs')
        .select('title')
        .eq('id', songId)
        .single();

      if (fetchError || !song) {
        throw new BadRequestException('Song not found');
      }
    }

    const { data, error } = await supabase
      .from('songs')
      .update({ admin_free_rotation: enabled })
      .eq('id', songId)
      .select()
      .single();

    if (error) {
      throw new BadRequestException(
        `Failed to toggle free rotation: ${error.message}`,
      );
    }

    this.logger.log(
      `Free rotation ${enabled ? 'enabled' : 'disabled'} for song ${songId}`,
    );
    return data;
  }

  /**
   * Get all songs currently in free rotation.
   */
  async getSongsInFreeRotation(radioId?: string): Promise<any[]> {
    const supabase = getSupabaseClient();
    const stationId = normalizeSongStationId(radioId);

    const { data, error } = await supabase
      .from('songs')
      .select(
        `
        id, title, status, duration_seconds,
        opt_in_free_play, admin_free_rotation, paid_play_count,
        play_count, like_count, last_played_at,
        artist_id, created_at,
        users!songs_artist_id_fkey(id, display_name, email)
      `,
      )
      .eq('status', 'approved')
      .or(`station_id.eq.${stationId},station_ids.cs.{${stationId}}`)
      .eq('admin_free_rotation', true)
      .order('last_played_at', { ascending: true, nullsFirst: true });

    if (error) {
      throw new BadRequestException(
        `Failed to fetch free rotation songs: ${error.message}`,
      );
    }

    return data || [];
  }

  // ========== Live Broadcast ==========

  async startLiveBroadcast(
    adminUserId: string,
  ): Promise<{ id: string; startedAt: string }> {
    const supabase = getSupabaseClient();
    const { data: existing } = await supabase
      .from('live_broadcast')
      .select('id')
      .eq('status', 'active')
      .maybeSingle();
    if (existing) {
      throw new BadRequestException(
        'A live broadcast is already active. Stop it first.',
      );
    }
    const { data, error } = await supabase
      .from('live_broadcast')
      .insert({
        status: 'active',
        started_by_user_id: adminUserId,
      })
      .select('id, started_at')
      .single();
    if (error)
      throw new BadRequestException(
        `Failed to start live broadcast: ${error.message}`,
      );
    this.logger.log(`Live broadcast started by admin ${adminUserId}`);
    return { id: data.id, startedAt: data.started_at };
  }

  async stopLiveBroadcast(): Promise<{ endedAt: string }> {
    const supabase = getSupabaseClient();
    const { data: row } = await supabase
      .from('live_broadcast')
      .select('id')
      .eq('status', 'active')
      .maybeSingle();
    if (!row) {
      throw new BadRequestException('No active live broadcast to stop.');
    }
    const endedAt = new Date().toISOString();
    const { error } = await supabase
      .from('live_broadcast')
      .update({ status: 'ended', ended_at: endedAt })
      .eq('id', row.id);
    if (error)
      throw new BadRequestException(
        `Failed to stop live broadcast: ${error.message}`,
      );
    this.logger.log('Live broadcast ended');
    return { endedAt };
  }

  async getLiveBroadcastStatus(): Promise<{
    active: boolean;
    startedAt?: string;
  }> {
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('live_broadcast')
      .select('started_at')
      .eq('status', 'active')
      .maybeSingle();
    return data
      ? { active: true, startedAt: data.started_at }
      : { active: false };
  }

  // ========== Browse Feed Management ==========

  async getFeedMedia(reportedOnly?: boolean): Promise<{
    items: Array<{
      id: string;
      type: string;
      fileUrl: string;
      title: string | null;
      description: string | null;
      createdAt: string;
      optInFeed: boolean;
      feedRemovedAt: string | null;
      provider: { userId: string; displayName: string | null };
      likeCount: number;
      reportCount: number;
      reports: Array<{ reason: string; createdAt: string; userId: string }>;
    }>;
  }> {
    const supabase = getSupabaseClient();
    const query = supabase
      .from('provider_portfolio_items')
      .select(
        `
        id,
        user_id,
        type,
        file_url,
        title,
        description,
        created_at,
        opt_in_feed,
        feed_removed_at,
        users (
          id,
          display_name
        )
      `,
      )
      .eq('opt_in_feed', true);

    const { data: rows, error } = await query.order('created_at', {
      ascending: false,
    });
    if (error) throw new BadRequestException(`Failed to fetch feed media: ${error.message}`);
    const items = (rows || []) as any[];

    if (items.length === 0) {
      return { items: [] };
    }

    const contentIds = items.map((r) => r.id);
    const { data: likeRows } = await supabase
      .from('browse_likes')
      .select('content_id')
      .in('content_id', contentIds);
    const likeCounts = new Map<string, number>();
    for (const row of likeRows || []) {
      likeCounts.set(row.content_id, (likeCounts.get(row.content_id) ?? 0) + 1);
    }

    const { data: reportRows } = await supabase
      .from('browse_reports')
      .select('content_id, reason, created_at, user_id')
      .in('content_id', contentIds)
      .order('created_at', { ascending: false });
    const reportsByContent = new Map<
      string,
      Array<{ reason: string; createdAt: string; userId: string }>
    >();
    for (const r of reportRows || []) {
      const list = reportsByContent.get(r.content_id) ?? [];
      list.push({
        reason: r.reason,
        createdAt: r.created_at,
        userId: r.user_id,
      });
      reportsByContent.set(r.content_id, list);
    }

    let result = items.map((row) => {
      const u = row.users;
      const reports = reportsByContent.get(row.id) ?? [];
      return {
        id: row.id,
        type: row.type,
        fileUrl: row.file_url,
        title: row.title ?? null,
        description: row.description ?? null,
        createdAt: row.created_at,
        optInFeed: row.opt_in_feed ?? true,
        feedRemovedAt: row.feed_removed_at ?? null,
        provider: { userId: row.user_id, displayName: u?.display_name ?? null },
        likeCount: likeCounts.get(row.id) ?? 0,
        reportCount: reports.length,
        reports,
      };
    });

    result = result.sort((a, b) => b.likeCount - a.likeCount);
    if (reportedOnly) {
      result = result.filter((r) => r.reportCount > 0);
    }
    return { items: result };
  }

  async removeFromFeed(contentId: string, adminId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { data: item } = await supabase
      .from('provider_portfolio_items')
      .select('id')
      .eq('id', contentId)
      .single();
    if (!item) throw new NotFoundException('Content not found');
    const { error } = await supabase
      .from('provider_portfolio_items')
      .update({
        feed_removed_at: new Date().toISOString(),
        feed_removed_by: adminId,
      })
      .eq('id', contentId);
    if (error) throw new BadRequestException(`Failed to remove from feed: ${error.message}`);
  }

  private async safeDeleteByContentId(
    table: string,
    contentId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from(table)
      .delete()
      .eq('content_id', contentId);
    if (error && !this.isMissingRelationError(error)) {
      this.logger.warn(`Cleanup delete failed for ${table}: ${error.message}`);
    }
  }

  async deleteFeedMedia(contentId: string, adminId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { data: item } = await supabase
      .from('provider_portfolio_items')
      .select('id, file_url')
      .eq('id', contentId)
      .single();
    if (!item) throw new NotFoundException('Content not found');

    // Best-effort cleanup for related browse interactions.
    await this.safeDeleteByContentId('browse_likes', contentId);
    await this.safeDeleteByContentId('browse_bookmarks', contentId);
    await this.safeDeleteByContentId('browse_reports', contentId);

    // Best-effort storage cleanup for portfolio media file.
    if ((item as { file_url?: string | null }).file_url) {
      await this.deleteFromStorage(
        'portfolio',
        (item as { file_url: string }).file_url,
      );
    }

    const { error } = await supabase
      .from('provider_portfolio_items')
      .delete()
      .eq('id', contentId);
    if (error)
      throw new BadRequestException(`Failed to delete social card: ${error.message}`);

    this.logger.log(`Deleted social card ${contentId} by admin ${adminId}`);
  }

  async listStreamerApplications(): Promise<
    Array<{
      userId: string;
      displayName: string | null;
      email: string | null;
      role: string | null;
      appliedAt: string;
    }>
  > {
    const supabase = getSupabaseClient();
    const { data: profiles, error } = await supabase
      .from('artist_live_profiles')
      .select('user_id, streaming_applied_at')
      .not('streaming_applied_at', 'is', null)
      .is('streaming_approved_at', null)
      .is('streaming_rejected_at', null)
      .order('streaming_applied_at', { ascending: false });
    if (error || !profiles?.length) return [];
    const userIds = profiles.map((p: { user_id: string }) => p.user_id);
    const { data: users } = await supabase
      .from('users')
      .select('id, display_name, email, role')
      .in('id', userIds);
    const userMap = new Map((users || []).map((u: any) => [u.id, u]));
    return profiles.map(
      (p: { user_id: string; streaming_applied_at: string }) => {
        const u = userMap.get(p.user_id);
        return {
          userId: p.user_id,
          displayName: u?.display_name ?? null,
          email: u?.email ?? null,
          role: u?.role ?? null,
          appliedAt: p.streaming_applied_at,
        };
      },
    );
  }

  async setStreamerApproval(
    userId: string,
    action: 'approve' | 'reject' | 'revoke',
  ): Promise<{ approved: boolean; approvedAt?: string; rejectedAt?: string }> {
    const supabase = getSupabaseClient();
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id')
      .eq('id', userId)
      .maybeSingle();
    if (userError || !user?.id) {
      throw new NotFoundException('User not found');
    }

    const now = new Date().toISOString();
    const { data: existing, error: loadError } = await supabase
      .from('artist_live_profiles')
      .select('user_id, streaming_applied_at')
      .eq('user_id', userId)
      .maybeSingle();
    if (loadError) {
      throw new BadRequestException(
        `Failed to load streamer profile: ${loadError.message}`,
      );
    }

    if (action === 'approve') {
      const payload = {
        user_id: userId,
        streaming_applied_at: existing?.streaming_applied_at ?? now,
        streaming_approved_at: now,
        streaming_rejected_at: null,
      };
      const { error } = existing
        ? await supabase
            .from('artist_live_profiles')
            .update(payload)
            .eq('user_id', userId)
        : await supabase.from('artist_live_profiles').insert(payload);
      if (error) {
        throw new BadRequestException(`Failed to approve: ${error.message}`);
      }
      this.logger.log(`Granted streamer access to ${userId}`);
      return { approved: true, approvedAt: now };
    }

    if (!existing) {
      if (action === 'revoke') {
        return { approved: false };
      }
      throw new BadRequestException('User has no streamer application to reject.');
    }

    const updates =
      action === 'revoke'
        ? {
            streaming_approved_at: null,
            streaming_rejected_at: now,
          }
        : { streaming_rejected_at: now };
    const { error } = await supabase
      .from('artist_live_profiles')
      .update(updates)
      .eq('user_id', userId);
    if (error) {
      throw new BadRequestException(`Failed to ${action}: ${error.message}`);
    }
    return { approved: false, rejectedAt: now };
  }

  // ========== Discover feed reports (posts + users) ==========

  async getDiscoverFeedPostReports(): Promise<{
    items: Array<{
      postId: string;
      imageUrl: string;
      mediaType: 'image' | 'video';
      caption: string | null;
      createdAt: string;
      author: {
        userId: string;
        displayName: string | null;
        username: string | null;
      };
      reportCount: number;
      moderationStatus: string;
      reports: Array<{
        reason: string;
        createdAt: string;
        reporter: { userId: string; displayName: string | null };
      }>;
    }>;
  }> {
    const supabase = getSupabaseClient();
    const { data: reportRows, error: reportsError } = await supabase
      .from('discover_feed_post_reports')
      .select('post_id, user_id, reason, created_at')
      .order('created_at', { ascending: false });
    if (reportsError) {
      if (this.isMissingRelationError(reportsError)) {
        return { items: [] };
      }
      throw new BadRequestException(
        `Failed to load post reports: ${reportsError.message}`,
      );
    }
    if (!reportRows?.length) return { items: [] };

    const postIds = [...new Set(reportRows.map((r) => r.post_id as string))];
    const reporterIds = [
      ...new Set(reportRows.map((r) => r.user_id as string)),
    ];

    const { data: posts, error: postsError } = await supabase
      .from('discover_feed_posts')
      .select(
        'id, author_user_id, image_url, caption, created_at, moderation_status, users!author_user_id(display_name, username)',
      )
      .in('id', postIds);
    if (postsError) {
      throw new BadRequestException(
        `Failed to load reported posts: ${postsError.message}`,
      );
    }

    const { data: reporters } = await supabase
      .from('users')
      .select('id, display_name')
      .in('id', reporterIds);
    const reporterById = new Map(
      (reporters ?? []).map((u) => [u.id as string, u]),
    );

    const postById = new Map(
      (posts ?? []).map((p) => [p.id as string, p as any]),
    );
    const reportsByPost = new Map<
      string,
      Array<{
        reason: string;
        createdAt: string;
        reporter: { userId: string; displayName: string | null };
      }>
    >();
    for (const row of reportRows) {
      const postId = row.post_id as string;
      const reporter = reporterById.get(row.user_id as string);
      const list = reportsByPost.get(postId) ?? [];
      list.push({
        reason: row.reason as string,
        createdAt: row.created_at as string,
        reporter: {
          userId: row.user_id as string,
          displayName: (reporter?.display_name as string | null) ?? null,
        },
      });
      reportsByPost.set(postId, list);
    }

    const inferMediaType = (url: string): 'image' | 'video' => {
      const normalized = url.toLowerCase();
      if (
        normalized.includes('.mp4') ||
        normalized.includes('.webm') ||
        normalized.includes('.mov')
      ) {
        return 'video';
      }
      return 'image';
    };

    const items = postIds
      .map((postId) => {
        const post = postById.get(postId);
        if (!post) return null;
        const author = post.users ?? {};
        const reports = reportsByPost.get(postId) ?? [];
        return {
          postId,
          imageUrl: post.image_url as string,
          mediaType: inferMediaType(String(post.image_url ?? '')),
          caption: (post.caption as string | null) ?? null,
          createdAt: post.created_at as string,
          author: {
            userId: post.author_user_id as string,
            displayName: (author.display_name as string | null) ?? null,
            username: (author.username as string | null) ?? null,
          },
          reportCount: reports.length,
          moderationStatus: String(post.moderation_status ?? 'visible'),
          reports,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item != null)
      .sort((a, b) => b.reportCount - a.reportCount);

    return { items };
  }

  async getUserReports(): Promise<{
    items: Array<{
      id: string;
      reason: string;
      createdAt: string;
      contextType: string | null;
      contextId: string | null;
      reporter: { userId: string; displayName: string | null };
      reportedUser: {
        userId: string;
        displayName: string | null;
        username: string | null;
        role: string | null;
      };
    }>;
  }> {
    const supabase = getSupabaseClient();
    const { data: rows, error } = await supabase
      .from('user_reports')
      .select(
        'id, reason, created_at, context_type, context_id, reporter_user_id, reported_user_id',
      )
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) {
      if (this.isMissingRelationError(error)) {
        return { items: [] };
      }
      throw new BadRequestException(
        `Failed to load user reports: ${error.message}`,
      );
    }
    if (!rows?.length) return { items: [] };

    const userIds = [
      ...new Set(
        rows.flatMap((r) => [
          r.reporter_user_id as string,
          r.reported_user_id as string,
        ]),
      ),
    ];
    const { data: users } = await supabase
      .from('users')
      .select('id, display_name, username, role')
      .in('id', userIds);
    const userById = new Map(
      (users ?? []).map((u) => [u.id as string, u as any]),
    );

    const items = rows.map((row) => {
      const reporter = userById.get(row.reporter_user_id as string);
      const reported = userById.get(row.reported_user_id as string);
      return {
        id: row.id as string,
        reason: row.reason as string,
        createdAt: row.created_at as string,
        contextType: (row.context_type as string | null) ?? null,
        contextId: (row.context_id as string | null) ?? null,
        reporter: {
          userId: row.reporter_user_id as string,
          displayName: (reporter?.display_name as string | null) ?? null,
        },
        reportedUser: {
          userId: row.reported_user_id as string,
          displayName: (reported?.display_name as string | null) ?? null,
          username: (reported?.username as string | null) ?? null,
          role: (reported?.role as string | null) ?? null,
        },
      };
    });

    return { items };
  }

  async restoreDiscoverFeedPost(postId: string): Promise<{ ok: true }> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('discover_feed_posts')
      .update({ moderation_status: 'visible', hidden_at: null })
      .eq('id', postId)
      .select('id')
      .maybeSingle();
    if (error || !data) throw new NotFoundException('Post not found');
    return { ok: true };
  }

  async deleteDiscoverFeedPost(postId: string, adminId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { data: post, error: loadError } = await supabase
      .from('discover_feed_posts')
      .select('id, image_url')
      .eq('id', postId)
      .single();
    if (loadError || !post) {
      throw new NotFoundException('Post not found');
    }

    if (post.image_url) {
      await this.deleteFromStorage('feed', post.image_url as string);
    }

    const { error } = await supabase
      .from('discover_feed_posts')
      .delete()
      .eq('id', postId);
    if (error) {
      throw new BadRequestException(`Failed to delete post: ${error.message}`);
    }

    this.logger.log(`Deleted discover feed post ${postId} by admin ${adminId}`);
  }

  /**
   * Email every user with a valid address the TestFlight beta invite.
   * Sends in the background so the admin request does not time out.
   */
  async broadcastTestFlightBetaInvite(): Promise<{
    queued: number;
    alreadyRunning: boolean;
  }> {
    if (!this.emailService.canDeliver()) {
      throw new BadRequestException(
        'Email is not configured. Set EMAIL_PROVIDER to resend or sendgrid and the matching API key on the backend, then retry.',
      );
    }
    if (this.testFlightInviteInFlight) {
      return { queued: 0, alreadyRunning: true };
    }

    const recipients = await this.listUniqueUserEmails();
    if (recipients.length === 0) {
      return { queued: 0, alreadyRunning: false };
    }

    this.testFlightInviteInFlight = true;
    void this.sendTestFlightInvites(recipients).finally(() => {
      this.testFlightInviteInFlight = false;
    });
    return { queued: recipients.length, alreadyRunning: false };
  }

  private async listUniqueUserEmails(): Promise<
    Array<{ email: string; displayName: string | null }>
  > {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('users')
      .select('email, display_name')
      .not('email', 'is', null)
      .limit(5000);
    if (error) {
      throw new BadRequestException(
        `Failed to load user emails: ${error.message}`,
      );
    }

    const seen = new Set<string>();
    const recipients: Array<{ email: string; displayName: string | null }> = [];
    for (const row of data ?? []) {
      const email = String(row.email ?? '')
        .trim()
        .toLowerCase();
      if (!email || !email.includes('@') || !email.includes('.') || seen.has(email)) {
        continue;
      }
      seen.add(email);
      recipients.push({
        email,
        displayName:
          typeof row.display_name === 'string' ? row.display_name : null,
      });
    }
    return recipients;
  }

  private async sendTestFlightInvites(
    recipients: Array<{ email: string; displayName: string | null }>,
  ): Promise<void> {
    let sent = 0;
    let failed = 0;
    for (const recipient of recipients) {
      try {
        const ok = await this.emailService.sendTestFlightBetaInvite(
          recipient.email,
          recipient.displayName,
        );
        if (ok) sent += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    this.logger.log(
      `TestFlight beta invite finished: sent=${sent} failed=${failed} total=${recipients.length}`,
    );
  }

  async getActivityFlags(limit = 30) {
    const supabase = getSupabaseClient();
    const flagQuery = await supabase
      .from('activity_flags')
      .select('id, user_id, reason, detail, created_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    const fallback =
      flagQuery.error &&
      `${flagQuery.error.message ?? ''}`.toLowerCase().includes('detail')
        ? await supabase
            .from('activity_flags')
            .select('id, user_id, reason, created_at')
            .order('created_at', { ascending: false })
            .limit(limit)
        : null;
    const data = (fallback?.data ?? flagQuery.data) as Array<{
      id: string;
      user_id: string;
      reason: string;
      detail?: string | null;
      created_at: string;
    }> | null;
    const error = fallback?.error ?? flagQuery.error;
    if (error) {
      const message = (error.message ?? '').toLowerCase();
      if (
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        message.includes('activity_flags')
      ) {
        return [];
      }
      throw new BadRequestException(error.message);
    }
    const rows = data ?? [];
    const userIds = [...new Set(rows.map((row) => row.user_id as string))];
    const names = new Map<
      string,
      { displayName: string | null; email: string | null }
    >();
    if (userIds.length > 0) {
      const users = await supabase
        .from('users')
        .select('id, display_name, email')
        .in('id', userIds);
      for (const user of users.data ?? []) {
        names.set(user.id as string, {
          displayName: (user.display_name as string | null) ?? null,
          email: (user.email as string | null) ?? null,
        });
      }
    }
    return rows.map((row) => {
      const who = names.get(row.user_id as string);
      return {
        id: row.id as string,
        userId: row.user_id as string,
        displayName: who?.displayName ?? null,
        email: who?.email ?? null,
        reason: row.reason as string,
        detail: (row.detail as string | null) ?? null,
        createdAt: row.created_at as string,
      };
    });
  }
}
