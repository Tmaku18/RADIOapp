import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { getSupabaseClient } from '../config/supabase.config';
import { CreateSongDto } from './dto/create-song.dto';
import {
  DEFAULT_BEAT_PRICE_CENTS,
  DEFAULT_SONG_PRICE_CENTS,
  snapToSongPriceTier,
} from '../payments/song-price-tiers';
import { ProRadioSubscriptionService } from '../pro-radio-subscription/pro-radio-subscription.service';
import { CopyrightService } from '../copyright/copyright.service';
import { LyricsService } from '../lyrics/lyrics.service';
import { PushNotificationService } from '../push-notifications/push-notification.service';
import { EmailService } from '../email/email.service';
import { promoteListenerToArtist } from '../users/promote-listener';
import { isActionFlood, stampVote } from '../common/vote-integrity';
import { markVotesChanged } from '../common/vote-cache';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadStoredObject } from '../common/media-store';
import {
  signSongAudioUrl,
  resolveSampleWindow,
  SONG_SAMPLE_MAX_SECONDS,
  SONG_SAMPLE_MIN_SECONDS,
} from '../common/song-audio.util';
import { genresForStations } from './discover-ranking';
import { DiscoverRankingService } from './discover-ranking.service';

export interface DiscoverSongCard {
  songId: string;
  artistId: string;
  artistName: string;
  artistDisplayName: string | null;
  artistAvatarUrl: string | null;
  artistHeadline: string | null;
  title: string;
  clipUrl: string;
  backgroundUrl: string | null;
  clipDurationSeconds: number;
  likeCount: number;
  likedByMe: boolean;
  genres?: string[];
}

export interface DiscoverFeedResponse {
  items: DiscoverSongCard[];
  nextCursor: string | null;
}

export interface DiscoverLikedListItem extends DiscoverSongCard {
  likedAt: string;
}

export interface SongLikeUser {
  userId: string;
  displayName: string | null;
  avatarUrl: string | null;
  likedAt: string;
}

interface ArtistLikeNotificationSettings {
  muted: boolean;
  minLikesTrigger: number;
  cooldownMinutes: number;
  lastNotifiedAt: string | null;
}

@Injectable()
export class SongsService {
  private readonly logger = new Logger(SongsService.name);
  private readonly discoverMaxClipSeconds = 15;
  private readonly ffmpegConfigured: boolean;
  // Guards against two overlapping sample backfills running at once.
  private sampleBackfillRunning = false;
  private readonly discoverRanking = new DiscoverRankingService();
  private trendingCache: { limit: number; at: number; value: unknown } | null =
    null;
  // Uploads are review-gated by default: a new song lands in `pending` and an
  // admin must approve it before it goes public / into free rotation. The
  // legacy beta behavior (auto-approve every upload) can be re-enabled only by
  // explicitly setting BETA_AUTO_FREE_ROTATION=true.
  private readonly betaAutoFreeRotation =
    (process.env.BETA_AUTO_FREE_ROTATION ?? 'false').toLowerCase() === 'true';
  private readonly defaultArtistLikeNotificationSettings: ArtistLikeNotificationSettings =
    {
      muted: false,
      minLikesTrigger: 1,
      cooldownMinutes: 0,
      lastNotifiedAt: null,
    };

  constructor(
    private readonly copyrightService: CopyrightService,
    private readonly lyricsService: LyricsService,
    private readonly pushNotificationService: PushNotificationService,
    private readonly emailService: EmailService,
    private readonly proRadioSub: ProRadioSubscriptionService,
  ) {
    const configuredPath = (process.env.FFMPEG_PATH || '').trim();
    const bundledPath = typeof ffmpegStatic === 'string' ? ffmpegStatic : '';
    // Prefer system ffmpeg (Alpine Dockerfile installs `/usr/bin/ffmpeg`).
    // `ffmpeg-static` is often a glibc binary and fails on musl.
    const systemPath = existsSync('/usr/bin/ffmpeg')
      ? '/usr/bin/ffmpeg'
      : existsSync('/usr/local/bin/ffmpeg')
        ? '/usr/local/bin/ffmpeg'
        : '';
    const ffmpegPath = configuredPath || systemPath || bundledPath;
    if (ffmpegPath) {
      ffmpeg.setFfmpegPath(ffmpegPath);
      this.ffmpegConfigured = true;
      this.logger.log(`FFmpeg path: ${ffmpegPath}`);
    } else {
      this.ffmpegConfigured = false;
      this.logger.warn('FFmpeg is not configured; Discover/sample trims will fail');
    }
  }

  /** Pick a real audio extension so ffmpeg can demux phone exports (m4a/aac). */
  private guessAudioExtension(
    sourceUrl: string,
    contentType?: string | null,
  ): string {
    const ct = (contentType ?? '').toLowerCase();
    const path = sourceUrl.toLowerCase().split('?')[0];
    if (ct.includes('mpeg') || path.endsWith('.mp3')) return 'mp3';
    if (ct.includes('wav') || path.endsWith('.wav')) return 'wav';
    if (
      ct.includes('mp4') ||
      ct.includes('m4a') ||
      ct.includes('aac') ||
      path.endsWith('.m4a') ||
      path.endsWith('.mp4') ||
      path.endsWith('.aac')
    ) {
      return 'm4a';
    }
    if (ct.includes('flac') || path.endsWith('.flac')) return 'flac';
    if (ct.includes('ogg') || path.endsWith('.ogg')) return 'ogg';
    if (ct.includes('webm') || path.endsWith('.webm')) return 'webm';
    return 'm4a';
  }

  private async createTrimmedDiscoverClip(params: {
    sourceUrl: string;
    artistId: string;
    songKey: string;
    startSeconds: number;
    endSeconds: number;
  }): Promise<string> {
    // The full track lives in the private `songs` bucket, so sign the source
    // before fetching it for trimming.
    const signedSource =
      (await signSongAudioUrl(params.sourceUrl)) ?? params.sourceUrl;
    const sourceResponse = await fetch(signedSource);
    if (!sourceResponse.ok) {
      throw new BadRequestException(
        `Failed to fetch source discover audio: ${sourceResponse.status} ${sourceResponse.statusText}`,
      );
    }
    const sourceBuffer = Buffer.from(await sourceResponse.arrayBuffer());
    if (!sourceBuffer.length) {
      throw new BadRequestException('Discover clip source audio is empty');
    }

    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ext = this.guessAudioExtension(
      params.sourceUrl,
      sourceResponse.headers.get('content-type'),
    );
    const inputPath = join(
      tmpdir(),
      `discover-input-${params.songKey}-${runId}.${ext}`,
    );
    const outputPath = join(
      tmpdir(),
      `discover-output-${params.songKey}-${runId}.mp3`,
    );
    const duration = params.endSeconds - params.startSeconds;

    try {
      if (!this.ffmpegConfigured) {
        throw new BadRequestException(
          'FFmpeg is not configured on the server. Set FFMPEG_PATH or install ffmpeg.',
        );
      }
      await fs.writeFile(inputPath, sourceBuffer);
      await new Promise<void>((resolve, reject) => {
        ffmpeg(inputPath)
          .seekInput(params.startSeconds)
          .duration(duration)
          .audioCodec('libmp3lame')
          .audioBitrate('192k')
          .format('mp3')
          .on('end', () => resolve())
          .on('error', (err) => reject(err))
          .save(outputPath);
      });

      const trimmedBuffer = await fs.readFile(outputPath);
      if (!trimmedBuffer.length) {
        throw new BadRequestException('Trimmed discover clip is empty');
      }

      const storagePath = `${params.artistId}/discover-clips/${params.songKey}-${Date.now()}.mp3`;
      try {
        return await uploadStoredObject(
          'songs',
          storagePath,
          trimmedBuffer,
          'audio/mpeg',
        );
      } catch (uploadError) {
        throw new BadRequestException(
          `Failed to upload trimmed discover clip: ${
            uploadError instanceof Error ? uploadError.message : uploadError
          }`,
        );
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(
        `Failed to trim discover clip. Ensure ffmpeg is available on the server or set FFMPEG_PATH. ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      await Promise.allSettled([fs.unlink(inputPath), fs.unlink(outputPath)]);
    }
  }

  /**
   * Render a <=30s preview sample from a song's full track and upload it to the
   * songs bucket. Returns the public sample URL (samples are freely previewable).
   */
  private async renderSongSample(params: {
    sourceUrl: string;
    artistId: string;
    songKey: string;
    startSeconds: number;
    endSeconds: number;
  }): Promise<string> {
    if (!this.ffmpegConfigured) {
      throw new BadRequestException(
        'FFmpeg is not configured on the server. Set FFMPEG_PATH or install ffmpeg.',
      );
    }
    const signedSource = (await signSongAudioUrl(params.sourceUrl)) ?? params.sourceUrl;
    const sourceResponse = await fetch(signedSource);
    if (!sourceResponse.ok) {
      throw new BadRequestException(
        `Failed to fetch source audio for sample: ${sourceResponse.status} ${sourceResponse.statusText}`,
      );
    }
    const sourceBuffer = Buffer.from(await sourceResponse.arrayBuffer());
    if (!sourceBuffer.length) {
      throw new BadRequestException('Sample source audio is empty');
    }

    const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ext = this.guessAudioExtension(
      params.sourceUrl,
      sourceResponse.headers.get('content-type'),
    );
    const inputPath = join(
      tmpdir(),
      `sample-input-${params.songKey}-${runId}.${ext}`,
    );
    const outputPath = join(
      tmpdir(),
      `sample-output-${params.songKey}-${runId}.mp3`,
    );
    const duration = Math.min(
      SONG_SAMPLE_MAX_SECONDS,
      Math.max(1, params.endSeconds - params.startSeconds),
    );

    try {
      await fs.writeFile(inputPath, sourceBuffer);
      await new Promise<void>((resolve, reject) => {
        ffmpeg(inputPath)
          .seekInput(params.startSeconds)
          .duration(duration)
          .audioCodec('libmp3lame')
          .audioBitrate('192k')
          .format('mp3')
          .on('end', () => resolve())
          .on('error', (err) => reject(err))
          .save(outputPath);
      });

      const sampleBuffer = await fs.readFile(outputPath);
      if (!sampleBuffer.length) {
        throw new BadRequestException('Rendered sample is empty');
      }

      const storagePath = `${params.artistId}/samples/${params.songKey}-${Date.now()}.mp3`;
      try {
        return await uploadStoredObject(
          'songs',
          storagePath,
          sampleBuffer,
          'audio/mpeg',
        );
      } catch (uploadError) {
        throw new BadRequestException(
          `Failed to upload sample: ${
            uploadError instanceof Error ? uploadError.message : uploadError
          }`,
        );
      }
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException(
        `Failed to render sample. Ensure ffmpeg is available on the server or set FFMPEG_PATH. ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      await Promise.allSettled([fs.unlink(inputPath), fs.unlink(outputPath)]);
    }
  }

  /**
   * Generate (or regenerate) the 30s preview sample for a song in the
   * background. Failures are logged but never block the caller. Used on upload.
   */
  generateSampleInBackground(songId: string): void {
    void this.regenerateSongSample(songId).catch(() => {
      // Best-effort: sample can be (re)generated later via the sample endpoint.
    });
  }

  /**
   * Render the Discover clip from stored trim windows after upload succeeds.
   * Failures are logged but never fail the upload itself.
   */
  generateDiscoverClipInBackground(songId: string): void {
    void this.regenerateDiscoverClip(songId).catch((err) => {
      this.logger.warn(
        `Background Discover clip failed for ${songId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  private async regenerateDiscoverClip(songId: string): Promise<string | null> {
    const supabase = getSupabaseClient();
    const { data: song } = await supabase
      .from('songs')
      .select(
        'id, artist_id, title, audio_url, discover_clip_url, discover_clip_start_seconds, discover_clip_end_seconds',
      )
      .eq('id', songId)
      .single();
    if (!song?.audio_url) return null;
    const start = Number(song.discover_clip_start_seconds);
    const end = Number(song.discover_clip_end_seconds);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      end - start > this.discoverMaxClipSeconds
    ) {
      return null;
    }
    const discoverClipUrl = await this.createTrimmedDiscoverClip({
      sourceUrl: song.discover_clip_url || song.audio_url,
      artistId: song.artist_id,
      songKey: (song.title ?? song.id)
        .replace(/[^a-z0-9]+/gi, '-')
        .toLowerCase()
        .slice(0, 40),
      startSeconds: start,
      endSeconds: end,
    });
    await supabase
      .from('songs')
      .update({
        discover_clip_url: discoverClipUrl,
        discover_enabled: true,
        discover_clip_duration_seconds: this.getDiscoverClipDuration(
          start,
          end,
        ),
      })
      .eq('id', songId);
    return discoverClipUrl;
  }

  private async regenerateSongSample(songId: string): Promise<string | null> {
    const supabase = getSupabaseClient();
    const { data: song } = await supabase
      .from('songs')
      .select(
        'id, artist_id, title, audio_url, duration_seconds, sample_start_seconds, sample_end_seconds',
      )
      .eq('id', songId)
      .single();
    if (!song?.audio_url) return null;
    const window = resolveSampleWindow(song);
    const sampleUrl = await this.renderSongSample({
      sourceUrl: song.audio_url,
      artistId: song.artist_id,
      songKey: (song.title ?? song.id)
        .replace(/[^a-z0-9]+/gi, '-')
        .toLowerCase()
        .slice(0, 40),
      startSeconds: window.startSeconds,
      endSeconds: window.endSeconds,
    });
    await supabase
      .from('songs')
      .update({
        sample_url: sampleUrl,
        sample_start_seconds: window.startSeconds,
        sample_end_seconds: window.endSeconds,
        updated_at: new Date().toISOString(),
      })
      .eq('id', songId);
    return sampleUrl;
  }

  /**
   * One-time (re-runnable) backfill: render the 30s sample for every approved
   * song that has a full track but no sample yet. Runs in the background with
   * limited concurrency so it never blocks the request or hammers ffmpeg.
   * Returns the count queued; progress is logged.
   */
  async backfillMissingSamples(options?: {
    limit?: number;
    concurrency?: number;
  }): Promise<{ queued: number; alreadyRunning: boolean }> {
    if (this.sampleBackfillRunning) {
      return { queued: 0, alreadyRunning: true };
    }
    const limit = Math.min(Math.max(options?.limit ?? 1000, 1), 5000);
    const supabase = getSupabaseClient();
    // Only target songs that have NO sample yet. We skip anything with a
    // rendered sample (sample_url) AND anything where a sample window was
    // explicitly chosen (sample_end_seconds is set when a sample is configured).
    // This guarantees the backfill never overwrites or deletes a sample an
    // artist or admin has already set — it only fills in truly-missing ones.
    const { data, error } = await supabase
      .from('songs')
      .select('id')
      .eq('status', 'approved')
      .not('audio_url', 'is', null)
      .is('sample_url', null)
      .is('sample_end_seconds', null)
      .limit(limit);
    if (error) {
      throw new BadRequestException(
        `Failed to load songs for sample backfill: ${error.message}`,
      );
    }
    const songIds = (data ?? [])
      .map((row: { id?: string }) => row?.id)
      .filter((id): id is string => !!id);
    if (songIds.length === 0) {
      return { queued: 0, alreadyRunning: false };
    }

    const concurrency = Math.min(Math.max(options?.concurrency ?? 2, 1), 4);
    this.sampleBackfillRunning = true;
    // Fire-and-forget: the admin request returns immediately.
    void this.runSampleBackfill(songIds, concurrency);
    return { queued: songIds.length, alreadyRunning: false };
  }

  private async runSampleBackfill(
    songIds: string[],
    concurrency: number,
  ): Promise<void> {
    const total = songIds.length;
    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    this.logger.log(
      `Sample backfill started: ${total} song(s), concurrency ${concurrency}`,
    );
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < songIds.length) {
        const index = cursor++;
        const songId = songIds[index];
        try {
          const url = await this.regenerateSongSample(songId);
          if (url) succeeded++;
          else failed++;
        } catch (err) {
          failed++;
          this.logger.warn(
            `Sample backfill failed for ${songId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        } finally {
          processed++;
          if (processed % 25 === 0 || processed === total) {
            this.logger.log(
              `Sample backfill progress: ${processed}/${total} (ok ${succeeded}, failed ${failed})`,
            );
          }
        }
      }
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, songIds.length) }, () =>
          worker(),
        ),
      );
      this.logger.log(
        `Sample backfill complete: ${succeeded} rendered, ${failed} failed of ${total}`,
      );
    } finally {
      this.sampleBackfillRunning = false;
    }
  }

  /**
   * Set the sample window (start; end = start + 30s clamped) and render the
   * preview. Allowed for the song's owner or an admin.
   */
  async setSongSample(
    requesterUserId: string,
    requesterRole: string | null | undefined,
    songId: string,
    startSeconds: number,
    endSeconds?: number | null,
  ): Promise<{
    id: string;
    sampleUrl: string | null;
    sampleStartSeconds: number;
    sampleEndSeconds: number;
  }> {
    const supabase = getSupabaseClient();
    const { data: song, error } = await supabase
      .from('songs')
      .select('id, artist_id, title, audio_url, duration_seconds')
      .eq('id', songId)
      .single();
    if (error || !song) throw new NotFoundException('Song not found');

    const isAdmin = requesterRole === 'admin';
    if (!isAdmin && song.artist_id !== requesterUserId) {
      throw new ForbiddenException('You can only edit your own songs');
    }
    if (!song.audio_url) {
      throw new BadRequestException('Song has no audio source');
    }

    // Round to the nearest half-second so the 0.5s nudges in the editor persist.
    const roundHalf = (n: number) => Math.round(n * 2) / 2;
    const duration = Math.max(0, Number(song.duration_seconds ?? 0) || 0);
    let start = Math.max(0, roundHalf(Number(startSeconds) || 0));
    if (duration > 0 && start >= duration) start = Math.max(0, duration - 1);

    // Determine the sample length. The window may be 5–30s; when no explicit
    // end is provided, default to the full 30s window.
    const maxRoom = duration > 0 ? Math.max(1, duration - start) : SONG_SAMPLE_MAX_SECONDS;
    const requestedEnd = Number(endSeconds);
    let length: number;
    if (Number.isFinite(requestedEnd) && requestedEnd > start) {
      length = roundHalf(requestedEnd) - start;
    } else {
      length = SONG_SAMPLE_MAX_SECONDS;
    }
    length = Math.max(
      Math.min(SONG_SAMPLE_MIN_SECONDS, maxRoom),
      Math.min(length, SONG_SAMPLE_MAX_SECONDS, maxRoom),
    );
    let end = start + length;
    if (duration > 0 && end > duration) end = duration;
    if (end <= start) end = start + Math.min(SONG_SAMPLE_MAX_SECONDS, duration || SONG_SAMPLE_MAX_SECONDS);

    const sampleUrl = await this.renderSongSample({
      sourceUrl: song.audio_url,
      artistId: song.artist_id,
      songKey: (song.title ?? song.id)
        .replace(/[^a-z0-9]+/gi, '-')
        .toLowerCase()
        .slice(0, 40),
      startSeconds: start,
      endSeconds: end,
    });

    const { error: updateError } = await supabase
      .from('songs')
      .update({
        sample_url: sampleUrl,
        sample_start_seconds: start,
        sample_end_seconds: end,
        updated_at: new Date().toISOString(),
      })
      .eq('id', songId);
    if (updateError) {
      throw new BadRequestException(
        `Failed to save sample: ${updateError.message}`,
      );
    }

    return {
      id: song.id,
      sampleUrl,
      sampleStartSeconds: start,
      sampleEndSeconds: end,
    };
  }

  /** True when the user purchased the song or uploaded it as the artist. */
  async isSongOwnedByUser(
    userId: string,
    song: { id: string; artist_id?: string | null },
  ): Promise<boolean> {
    if (song.artist_id && song.artist_id === userId) return true;
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('song_purchases')
      .select('id')
      .eq('user_id', userId)
      .eq('song_id', song.id)
      .eq('status', 'completed')
      .maybeSingle();
    return !!data;
  }

  /**
   * True when the user owns, is admin, has purchased the song, or (for
   * streaming only) has an active Pro-Radio sub and the song opted in.
   */
  async hasSongEntitlement(
    userId: string,
    userRole: string | null | undefined,
    song: {
      id: string;
      artist_id?: string | null;
      opt_in_pro_radio?: boolean | null;
      product_kind?: string | null;
      status?: string | null;
    },
    options?: { download?: boolean },
  ): Promise<boolean> {
    if (userRole === 'admin') return true;
    if (await this.isSongOwnedByUser(userId, song)) return true;
    // Downloads require ownership — Pro-Radio is stream-only.
    if (options?.download) return false;
    if ((song.product_kind ?? 'song') === 'beat') return false;
    if (song.opt_in_pro_radio !== true) return false;
    const status = (song.status ?? '').toLowerCase();
    if (status && status !== 'approved' && status !== 'active') return false;
    const access = await this.proRadioSub.getAccess(userId);
    return access.hasAccess;
  }

  /**
   * Resolve a signed, playable URL for the FULL track if the user is entitled
   * (owner/admin/purchaser/Pro-Radio stream). Otherwise throws Forbidden.
   */
  async getEntitledFullUrl(
    userId: string,
    userRole: string | null | undefined,
    songId: string,
    options?: { download?: boolean },
  ): Promise<{ url: string; title: string; artistName: string | null }> {
    const supabase = getSupabaseClient();
    const { data: song, error } = await supabase
      .from('songs')
      .select(
        'id, artist_id, title, artist_name, audio_url, product_kind, is_for_sale, status, opt_in_pro_radio',
      )
      .eq('id', songId)
      .single();
    if (error || !song) throw new NotFoundException('Song not found');

    const entitled = await this.hasSongEntitlement(userId, userRole, song, {
      download: options?.download,
    });
    const isBeatPreview =
      !options?.download &&
      (song as { product_kind?: string }).product_kind === 'beat' &&
      (song as { is_for_sale?: boolean }).is_for_sale !== false &&
      ((song as { status?: string }).status === 'approved' ||
        (song as { status?: string }).status === 'active');
    if (!entitled && options?.download) {
      throw new ForbiddenException('Purchase this track to download it');
    }
    if (!entitled && !isBeatPreview) {
      throw new ForbiddenException(
        'Purchase this song or subscribe to Pro-Radio to play it',
      );
    }
    const downloadName = options?.download
      ? `${(song.artist_name ?? 'track').trim()} - ${(song.title ?? 'track').trim()}.mp3`.replace(
          /[\\/:*?"<>|]+/g,
          '_',
        )
      : false;
    const url = await signSongAudioUrl(song.audio_url, {
      download: downloadName,
      expiresInSeconds: 60 * 60,
    });
    if (!url) {
      throw new BadRequestException('Unable to resolve audio for this song');
    }
    return {
      url,
      title: song.title ?? '',
      artistName: song.artist_name ?? null,
    };
  }

  /**
   * Pro-Networx Beat Marketplace — approved beats listed for sale.
   * Buyers can stream the full beat before purchasing; download still requires
   * entitlement via [getEntitledFullUrl].
   */
  async listMarketplaceBeats(options?: {
    q?: string;
    artistId?: string;
    limit?: number;
    offset?: number;
  }) {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(options?.limit ?? 24, 1), 100);
    const offset = Math.max(options?.offset ?? 0, 0);
    const q = (options?.q ?? '').trim();
    const artistId = (options?.artistId ?? '').trim();

    // listen_count is not a songs column — unique listens come from
    // get_song_listen_count (see getListenCountBySongId).
    const beatSelect =
      'id, title, artist_name, artist_id, artwork_url, audio_url, sample_url, duration_seconds, like_count, play_count, price_cents, is_for_sale, product_kind, status, created_at';

    let query = supabase
      .from('songs')
      .select(beatSelect)
      .eq('product_kind', 'beat')
      .eq('is_for_sale', true)
      .in('status', ['approved', 'active'])
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (artistId) query = query.eq('artist_id', artistId);
    const safeQuery = q.replace(/[%_,.()\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (safeQuery) {
      query = query.or(
        `title.ilike.%${safeQuery}%,artist_name.ilike.%${safeQuery}%`,
      );
    }

    let { data, error } = await query;
    if (error && this.isMissingColumnError(error, 'product_kind')) {
      return [];
    }
    if (error && this.isMissingColumnError(error, 'deleted_at')) {
      let retry = supabase
        .from('songs')
        .select(beatSelect)
        .eq('product_kind', 'beat')
        .eq('is_for_sale', true)
        .in('status', ['approved', 'active'])
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);
      if (artistId) retry = retry.eq('artist_id', artistId);
      if (safeQuery) {
        retry = retry.or(
          `title.ilike.%${safeQuery}%,artist_name.ilike.%${safeQuery}%`,
        );
      }
      const again = await retry;
      data = again.data;
      error = again.error;
    }
    if (error) {
      throw new BadRequestException(`Failed to load beats: ${error.message}`);
    }

    const rows = data ?? [];
    const listensBySongId = await this.getListenCountBySongId(
      rows.map((s) => s.id as string),
    );
    return Promise.all(
      rows.map(async (song) => ({
        id: song.id,
        title: song.title,
        artistName: song.artist_name,
        artistId: song.artist_id,
        artworkUrl: song.artwork_url,
        durationSeconds: song.duration_seconds,
        likeCount: song.like_count ?? 0,
        playCount: song.play_count ?? 0,
        listenCount:
          listensBySongId.get(song.id) ?? song.play_count ?? 0,
        priceCents: song.price_cents ?? 999,
        forSale: song.is_for_sale !== false,
        productKind: 'beat' as const,
        status: song.status,
        createdAt: song.created_at,
        // Full listen-before-buy: signed stream of the master (not a 30s sample).
        previewUrl:
          (await signSongAudioUrl(song.audio_url ?? song.sample_url ?? null, {
            expiresInSeconds: 60 * 30,
          })) ?? null,
      })),
    );
  }

  /**
   * "My Music": songs the user has purchased PLUS their own uploads (artists
   * always own their tracks), newest first. Own uploads are flagged with
   * `isOwnUpload` so clients can badge them.
   */
  async getPurchasedSongs(userId: string) {
    const supabase = getSupabaseClient();
    const { data: purchaseRows, error } = await supabase
      .from('song_purchases')
      .select('song_id, created_at, amount_cents, currency')
      .eq('user_id', userId)
      .eq('status', 'completed')
      .order('created_at', { ascending: false });
    if (error && !this.isMissingTableError(error, 'song_purchases')) {
      throw new Error(`Failed to load purchases: ${error.message}`);
    }
    const purchases = purchaseRows ?? [];

    const songColumns =
      'id, title, artist_name, artist_id, artwork_url, duration_seconds, like_count, play_count, created_at';

    // The user's own uploads belong in their library too.
    let ownQuery = await supabase
      .from('songs')
      .select(songColumns)
      .eq('artist_id', userId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    if (ownQuery.error && this.isMissingColumnError(ownQuery.error, 'deleted_at')) {
      ownQuery = await supabase
        .from('songs')
        .select(songColumns)
        .eq('artist_id', userId)
        .order('created_at', { ascending: false });
    }
    const ownSongs = ownQuery.data ?? [];

    const purchasedIds = purchases.map((p) => p.song_id);
    const { data: purchasedSongs } = purchasedIds.length
      ? await supabase.from('songs').select(songColumns).in('id', purchasedIds)
      : { data: [] as typeof ownSongs };
    const byId = new Map((purchasedSongs ?? []).map((s) => [s.id, s]));

    type LibraryRow = {
      id: string;
      title: string;
      artistName: string;
      artistId: string;
      artworkUrl: string | null;
      durationSeconds: number | null;
      likeCount: number;
      playCount: number;
      purchasedAt: string;
      amountCents: number;
      currency: string;
      owned: boolean;
      isOwnUpload: boolean;
    };

    const rows: LibraryRow[] = [];
    const seen = new Set<string>();

    for (const s of ownSongs) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      rows.push({
        id: s.id,
        title: s.title,
        artistName: s.artist_name,
        artistId: s.artist_id,
        artworkUrl: s.artwork_url,
        durationSeconds: s.duration_seconds,
        likeCount: s.like_count ?? 0,
        playCount: s.play_count ?? 0,
        purchasedAt: s.created_at,
        amountCents: 0,
        currency: 'usd',
        owned: true,
        isOwnUpload: true,
      });
    }

    for (const p of purchases) {
      const s = byId.get(p.song_id);
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      rows.push({
        id: s.id,
        title: s.title,
        artistName: s.artist_name,
        artistId: s.artist_id,
        artworkUrl: s.artwork_url,
        durationSeconds: s.duration_seconds,
        likeCount: s.like_count ?? 0,
        playCount: s.play_count ?? 0,
        purchasedAt: p.created_at,
        amountCents: p.amount_cents ?? 0,
        currency: p.currency ?? 'usd',
        owned: true,
        isOwnUpload: false,
      });
    }

    rows.sort((a, b) => (b.purchasedAt ?? '').localeCompare(a.purchasedAt ?? ''));
    return rows;
  }

  private async upsertCoreLikeWithFallback(
    userId: string,
    songId: string,
    artistId: string | null | undefined,
  ): Promise<void> {
    const supabase = getSupabaseClient();
    const withArtist = {
      user_id: userId,
      song_id: songId,
      artist_id: artistId ?? null,
    };
    let likeRes = await supabase
      .from('likes')
      .upsert(withArtist, { onConflict: 'user_id,song_id' });

    if (
      likeRes.error &&
      this.isMissingColumnError(likeRes.error, 'artist_id')
    ) {
      const withoutArtist = {
        user_id: userId,
        song_id: songId,
      };
      likeRes = await supabase
        .from('likes')
        .upsert(withoutArtist, { onConflict: 'user_id,song_id' });
    }

    if (likeRes.error) {
      throw new Error(
        `Failed to save discover like fallback: ${likeRes.error.message}`,
      );
    }
  }

  private isMissingTableError(error: unknown, tableName: string): boolean {
    const maybe = error as { code?: string; message?: string } | null;
    const message = (maybe?.message ?? '').toLowerCase();
    if (maybe?.code === '42P01') {
      return message.includes(tableName.toLowerCase());
    }
    // PostgREST schema cache error format for missing table:
    // "Could not find the table 'table_name' in the schema cache"
    if (maybe?.code === 'PGRST205') {
      return (
        message.includes(`'${tableName.toLowerCase()}'`) ||
        message.includes(tableName.toLowerCase())
      );
    }
    return false;
  }

  private isMissingColumnError(error: unknown, columnName: string): boolean {
    const maybe = error as { code?: string; message?: string } | null;
    const message = (maybe?.message ?? '').toLowerCase();
    if (maybe?.code === '42703') {
      return message.includes(columnName.toLowerCase());
    }
    // PostgREST schema cache error format:
    // "Could not find the 'column_name' column of 'table' in the schema cache"
    if (maybe?.code === 'PGRST204') {
      return (
        message.includes(`'${columnName.toLowerCase()}'`) ||
        message.includes(columnName.toLowerCase())
      );
    }
    return false;
  }

  private isMissingAnyColumnError(
    error: unknown,
    columnNames: string[],
  ): boolean {
    return columnNames.some((columnName) =>
      this.isMissingColumnError(error, columnName),
    );
  }

  private isMissingArtistLikeNotificationSettingsTable(
    error: unknown,
  ): boolean {
    return this.isMissingTableError(error, 'artist_like_notification_settings');
  }

  private mapArtistLikeNotificationSettings(
    row: any,
  ): ArtistLikeNotificationSettings {
    return {
      muted: row?.muted === true,
      minLikesTrigger: Math.max(1, Number(row?.min_likes_trigger ?? 1)),
      cooldownMinutes: Math.max(0, Number(row?.cooldown_minutes ?? 0)),
      lastNotifiedAt:
        typeof row?.last_notified_at === 'string' ? row.last_notified_at : null,
    };
  }

  private async getArtistLikeNotificationSettings(
    artistId: string,
  ): Promise<ArtistLikeNotificationSettings> {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('artist_like_notification_settings')
      .select('muted, min_likes_trigger, cooldown_minutes, last_notified_at')
      .eq('user_id', artistId)
      .maybeSingle();

    if (error) {
      if (this.isMissingArtistLikeNotificationSettingsTable(error)) {
        return this.defaultArtistLikeNotificationSettings;
      }
      throw new Error(
        `Failed to load artist like notification settings: ${error.message}`,
      );
    }

    if (!data) {
      return this.defaultArtistLikeNotificationSettings;
    }

    return this.mapArtistLikeNotificationSettings(data);
  }

  private async updateArtistLikeLastNotified(artistId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('artist_like_notification_settings')
      .upsert(
        {
          user_id: artistId,
          last_notified_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' },
      );
    if (error && !this.isMissingArtistLikeNotificationSettingsTable(error)) {
      throw new Error(
        `Failed to update like notification timestamp: ${error.message}`,
      );
    }
  }

  private async maybeNotifyArtistLike(
    likerId: string,
    songId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();

    try {
      const { data: song } = await supabase
        .from('songs')
        .select('id, title, artist_id')
        .eq('id', songId)
        .single();
      if (!song?.artist_id) return;
      if (song.artist_id === likerId) return;

      const settings = await this.getArtistLikeNotificationSettings(
        song.artist_id,
      );
      if (settings.muted) return;

      const { count } = await supabase
        .from('likes')
        .select('*', { count: 'exact', head: true })
        .eq('song_id', songId);
      const likeCount = count ?? 0;

      if (settings.minLikesTrigger > 1) {
        if (likeCount < settings.minLikesTrigger) return;
        if (likeCount % settings.minLikesTrigger !== 0) return;
      }

      if (settings.cooldownMinutes > 0 && settings.lastNotifiedAt) {
        const elapsedMs =
          Date.now() - new Date(settings.lastNotifiedAt).getTime();
        const cooldownMs = settings.cooldownMinutes * 60 * 1000;
        if (Number.isFinite(elapsedMs) && elapsedMs < cooldownMs) return;
      }

      const { data: liker } = await supabase
        .from('users')
        .select('display_name, email')
        .eq('id', likerId)
        .maybeSingle();
      const likerLabel = liker?.display_name || liker?.email || 'Someone';

      const title = 'New like on your song';
      const message =
        settings.minLikesTrigger > 1
          ? `"${song.title}" reached ${likeCount} likes.`
          : `${likerLabel} liked "${song.title}".`;

      await supabase.from('notifications').insert({
        user_id: song.artist_id,
        type: 'song_liked',
        title,
        message,
        metadata: {
          songId: song.id,
          likerId,
          likeCount,
          minLikesTrigger: settings.minLikesTrigger,
        },
        read: false,
      });

      await this.updateArtistLikeLastNotified(song.artist_id);
    } catch {
      // Best-effort only; like action should not fail if notification fails.
      return;
    }
  }

  private getDiscoverClipDuration(
    start?: number | null,
    end?: number | null,
  ): number {
    if (
      start != null &&
      end != null &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      end > start
    ) {
      const computed = Math.round((end - start) * 100) / 100;
      return Math.min(15, Math.max(1, computed));
    }
    return 15;
  }

  private stableHash(input: string): number {
    // FNV-1a 32-bit hash for more stable dispersion than the old bit-shift hash.
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  }

  private createSeededRng(seed: number): () => number {
    // Mulberry32 PRNG: deterministic and fast for shuffle use-cases.
    let t = seed >>> 0;
    return () => {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), t | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Deterministic pseudo-random order per user.
   * Keeps pagination stable while still randomizing card order across users.
   */
  private sortDiscoverRowsForUser(
    rows: any[],
    userId: string,
    seed?: string | null,
  ): any[] {
    const seedKey = (seed ?? '').trim() || 'default-seed';
    const list = [...rows];
    if (list.length <= 1) return list;

    const baseSeed = this.stableHash(`${userId}:${seedKey}:${list.length}`);
    const rng = this.createSeededRng(baseSeed);

    // Deterministic Fisher-Yates shuffle (stable pagination for same seed).
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }

    // Rotate start index so one song doesn't keep sticking to the top.
    const rotateBy =
      this.stableHash(`start:${userId}:${seedKey}`) % list.length;
    if (rotateBy > 0) {
      return list.slice(rotateBy).concat(list.slice(0, rotateBy));
    }
    return list;
  }

  /**
   * Discover clips live in the private `songs` bucket; sign each card's clipUrl
   * so clients can play the preview without the bucket being public.
   */
  private async signDiscoverClipUrls<T extends { clipUrl?: string | null }>(
    items: T[],
  ): Promise<T[]> {
    return Promise.all(
      items.map(async (item) => ({
        ...item,
        clipUrl: (await signSongAudioUrl(item.clipUrl ?? null)) ?? item.clipUrl,
      })),
    );
  }

  private toDiscoverCard(
    song: any,
    artist: any,
    likeCountBySongId: Map<string, number>,
    likedSongIds: Set<string>,
  ): DiscoverSongCard {
    return {
      songId: song.id,
      artistId: song.artist_id,
      artistName: song.artist_name,
      artistDisplayName: artist?.display_name ?? null,
      artistAvatarUrl: artist?.avatar_url ?? null,
      artistHeadline: artist?.headline ?? null,
      title: song.title,
      clipUrl: song.discover_clip_url,
      backgroundUrl: song.discover_background_url ?? song.artwork_url ?? null,
      clipDurationSeconds: this.getDiscoverClipDuration(
        song.discover_clip_start_seconds,
        song.discover_clip_end_seconds,
      ),
      likeCount: likeCountBySongId.get(song.id) ?? 0,
      likedByMe: likedSongIds.has(song.id),
      genres: genresForStations([
        song.station_id ?? '',
        ...(Array.isArray(song.station_ids) ? song.station_ids : []),
      ]),
    };
  }

  private async maybeEmitRisingStarForCurrentPlay(
    songId: string,
  ): Promise<void> {
    const supabase = getSupabaseClient();

    try {
      // rotation_queue position 0 is the current "now playing" state (DB fallback for Redis).
      const { data: rotation } = await supabase
        .from('rotation_queue')
        .select('song_id, played_at')
        .eq('position', 0)
        .single();

      const currentSongIdRaw = rotation?.song_id as string | undefined;
      const playedAtIso = rotation?.played_at as string | undefined;
      if (!currentSongIdRaw || !playedAtIso) return;

      const isAdmin = currentSongIdRaw.startsWith('admin:');
      const currentSongId = currentSongIdRaw.replace(/^admin:|^song:/, '');
      if (isAdmin) return;
      if (currentSongId !== songId) return;

      const playedAtMs = new Date(playedAtIso).getTime();
      if (!Number.isFinite(playedAtMs)) return;
      const lowerIso = new Date(playedAtMs - 5000).toISOString();

      const { data: playRows } = await supabase
        .from('plays')
        .select('id, listener_count, played_at')
        .eq('song_id', songId)
        .gte('played_at', lowerIso)
        .order('played_at', { ascending: false })
        .limit(1);

      const play = (playRows ?? [])[0] as
        | { id: string; listener_count: number | null; played_at: string }
        | undefined;
      if (!play?.id) return;
      const listenersAtStart = play.listener_count ?? 0;
      if (listenersAtStart <= 0) return;

      const { count: likesDuring } = await supabase
        .from('likes')
        .select('*', { count: 'exact', head: true })
        .eq('song_id', songId)
        .gte('created_at', playedAtIso);

      const likes = likesDuring ?? 0;
      const conversion = likes / listenersAtStart;
      if (conversion < 0.05) return;

      const { data: song } = await supabase
        .from('songs')
        .select('title, artist_name, artist_id')
        .eq('id', songId)
        .single();

      const payload = {
        type: 'rising_star',
        songId,
        playId: play.id,
        songTitle: song?.title ?? 'A song',
        artistId: song?.artist_id ?? null,
        artistName: song?.artist_name ?? 'An artist',
        likesDuring: likes,
        listenersAtStart,
        conversion,
      };

      const { error } = await supabase.from('station_events').insert({
        station_id: 'global',
        type: 'rising_star',
        play_id: play.id,
        song_id: songId,
        payload,
      });

      if (error) {
        // Unique constraint prevents spam; ignore duplicates.
        if (error.code === '23505') return;
      }
    } catch {
      // Best-effort only; never break liking.
      return;
    }
  }

  /**
   * Status/visibility fields applied to a freshly uploaded song.
   * By default a new song goes to `pending` and an admin must approve it before
   * it becomes public / enters free rotation. The legacy beta auto-approval
   * (BETA_AUTO_FREE_ROTATION=true) places it straight into free rotation.
   */
  private uploadStatusFields(): Record<string, unknown> {
    if (this.betaAutoFreeRotation) {
      return { status: 'approved', is_public: true, admin_free_rotation: true };
    }
    // Keep it private until approved so a pending upload can't leak into any
    // public/rotation query even if is_public defaults to TRUE in the schema.
    return { status: 'pending', is_public: false, admin_free_rotation: false };
  }

  async createSong(userId: string, createSongDto: CreateSongDto) {
    const supabase = getSupabaseClient();
    const productKind =
      createSongDto.productKind === 'beat' ? 'beat' : 'song';
    const isBeat = productKind === 'beat';

    // Songs need the radio opt-in; beats are marketplace inventory (not rotation).
    if (!isBeat && createSongDto.optInFullSongRadio !== true) {
      throw new BadRequestException(
        'You must accept the NETWORX Full-Song Radio Opt-In Agreement to submit for rotation.',
      );
    }

    const { data: user } = await supabase
      .from('users')
      .select('role, email, display_name')
      .eq('id', userId)
      .single();

    if (!user) {
      throw new ForbiddenException('User not found');
    }
    // A listener who starts an upload is promoted to artist automatically.
    if (user.role === 'listener') {
      await promoteListenerToArtist(userId);
    } else if (
      ![
        'artist',
        'service_provider',
        'admin',
        'dj',
        'musician',
      ].includes(user.role)
    ) {
      throw new ForbiddenException('This account cannot upload songs.');
    }

    const discoverStartRaw = createSongDto.discoverClipStartSeconds;
    const discoverEndRaw = createSongDto.discoverClipEndSeconds;
    let discoverClipUrl = createSongDto.discoverClipUrl ?? null;
    let discoverEnabled = !!discoverClipUrl;
    const discoverClipStartSeconds =
      discoverStartRaw != null ? Number(discoverStartRaw) : null;
    const discoverClipEndSeconds =
      discoverEndRaw != null ? Number(discoverEndRaw) : null;

    const hasTrimRange =
      discoverClipStartSeconds != null &&
      discoverClipEndSeconds != null &&
      Number.isFinite(discoverClipStartSeconds) &&
      Number.isFinite(discoverClipEndSeconds);

    // When the artist sets a Discover window, persist the range and trim in the
    // background after insert. Sync ffmpeg trim used to fail the whole upload
    // (m4a demux / missing Alpine ffmpeg) with a generic client 400.
    let needsBackgroundDiscoverClip = false;
    if (hasTrimRange) {
      if (
        discoverClipStartSeconds < 0 ||
        discoverClipEndSeconds <= discoverClipStartSeconds
      ) {
        throw new BadRequestException(
          'Discover clip trim range must be valid and end must be greater than start',
        );
      }
      if (
        discoverClipEndSeconds - discoverClipStartSeconds >
        this.discoverMaxClipSeconds
      ) {
        throw new BadRequestException(
          `Discover clip trim range must be ${this.discoverMaxClipSeconds} seconds or less`,
        );
      }
      discoverEnabled = true;
      if (!discoverClipUrl) {
        needsBackgroundDiscoverClip = true;
      }
    } else if (discoverStartRaw != null || discoverEndRaw != null) {
      throw new BadRequestException(
        'Provide both discover clip start and end seconds to trim',
      );
    }

    // Listener-facing sample preview window (rendered from the main track by the
    // background sample generator below). When provided, it makes the artist's
    // chosen window authoritative so the auto-render doesn't fall back to the
    // first 30 seconds.
    const sampleStartRaw = createSongDto.sampleStartSeconds;
    const sampleEndRaw = createSongDto.sampleEndSeconds;
    const sampleStartSeconds =
      sampleStartRaw != null && Number.isFinite(Number(sampleStartRaw))
        ? Number(sampleStartRaw)
        : null;
    const sampleEndSeconds =
      sampleEndRaw != null && Number.isFinite(Number(sampleEndRaw))
        ? Number(sampleEndRaw)
        : null;

    const normalizedStationIds = [
      ...new Set(
        (
          Array.isArray(createSongDto.stationIds) &&
          createSongDto.stationIds.length > 0
            ? createSongDto.stationIds
            : [createSongDto.stationId]
        )
          .map((id) => (id ?? '').trim())
          .filter(Boolean),
      ),
    ];
    if (normalizedStationIds.length === 0) {
      throw new BadRequestException('At least one station is required');
    }
    const primaryStationId = normalizedStationIds[0];

    const statusFields = this.uploadStatusFields();
    const priceCentsRaw = createSongDto.priceCents;
    const defaultPriceCents = isBeat
      ? DEFAULT_BEAT_PRICE_CENTS
      : DEFAULT_SONG_PRICE_CENTS;
    // Prices must land on a store-sellable tier — see song-price-tiers.ts.
    const priceCents =
      priceCentsRaw != null && Number.isFinite(Number(priceCentsRaw))
        ? snapToSongPriceTier(priceCentsRaw, defaultPriceCents)
        : defaultPriceCents;
    const forSale =
      createSongDto.forSale !== undefined
        ? createSongDto.forSale === true
        : isBeat
          ? true
          : true;

    const albumId =
      typeof createSongDto.albumId === 'string' && createSongDto.albumId.trim()
        ? createSongDto.albumId.trim()
        : null;
    if (albumId) {
      const { data: albumRow, error: albumError } = await supabase
        .from('albums')
        .select('id')
        .eq('id', albumId)
        .eq('artist_id', userId)
        .maybeSingle();
      if (albumError || !albumRow) {
        throw new BadRequestException('Album not found');
      }
    }
    let trackNumber =
      createSongDto.trackNumber != null &&
      Number.isFinite(Number(createSongDto.trackNumber))
        ? Math.max(1, Math.floor(Number(createSongDto.trackNumber)))
        : null;
    if (albumId && trackNumber == null) {
      const { count } = await supabase
        .from('songs')
        .select('id', { count: 'exact', head: true })
        .eq('album_id', albumId);
      trackNumber = (count ?? 0) + 1;
    }

    const baseInsertPayload = {
      artist_id: userId,
      title: createSongDto.title,
      artist_name: createSongDto.artistName,
      artist_origin_city: createSongDto.artistOriginCity,
      artist_origin_state: createSongDto.artistOriginState,
      audio_url: createSongDto.audioUrl,
      artwork_url: createSongDto.artworkUrl,
      duration_seconds: createSongDto.durationSeconds || 180, // Default 3 min if not provided
      station_id: primaryStationId,
      station_ids: normalizedStationIds,
      sample_start_seconds: sampleStartSeconds,
      sample_end_seconds: sampleEndSeconds,
      // Songs are explicit by default; uploaders opt out by unchecking the box.
      is_explicit: createSongDto.isExplicit !== false,
      opt_in_full_song_radio: isBeat
        ? false
        : createSongDto.optInFullSongRadio === true,
      // All-rights upload checkbox also authorizes Pro-Radio on-demand streaming.
      opt_in_pro_radio: isBeat
        ? false
        : createSongDto.optInFullSongRadio === true,
      opt_in_dj_livestreams: isBeat
        ? false
        : createSongDto.optInDjLivestreams === true ||
          createSongDto.optInFullSongRadio === true,
      opt_in_dj_archived_mixes: isBeat
        ? false
        : createSongDto.optInDjArchivedMixes === true,
      product_kind: productKind,
      price_cents: priceCents,
      is_for_sale: forSale,
      album_id: albumId,
      track_number: albumId ? trackNumber : null,
      ...statusFields,
      // Beats stay off radio rotation; buyers browse the marketplace.
      // Applied after statusFields so beta auto-approve cannot force public.
      ...(isBeat
        ? {
            is_public: false,
            opt_in_full_song_radio: false,
            opt_in_pro_radio: false,
          }
        : {}),
    };
    const legacyBaseInsertPayload = {
      artist_id: userId,
      title: createSongDto.title,
      artist_name: createSongDto.artistName,
      audio_url: createSongDto.audioUrl,
      artwork_url: createSongDto.artworkUrl,
      duration_seconds: createSongDto.durationSeconds || 180,
      station_id: primaryStationId,
      sample_start_seconds: sampleStartSeconds,
      sample_end_seconds: sampleEndSeconds,
      ...statusFields,
    };

    const discoverInsertPayload = {
      ...baseInsertPayload,
      discover_enabled: discoverEnabled,
      discover_clip_url: discoverClipUrl,
      discover_background_url: createSongDto.discoverBackgroundUrl ?? null,
      discover_clip_start_seconds: discoverClipStartSeconds,
      discover_clip_end_seconds: discoverClipEndSeconds,
      discover_clip_duration_seconds: this.getDiscoverClipDuration(
        discoverClipStartSeconds,
        discoverClipEndSeconds,
      ),
    };
    const legacyDiscoverInsertPayload = {
      ...legacyBaseInsertPayload,
      discover_enabled: discoverEnabled,
      discover_clip_url: discoverClipUrl,
      discover_background_url: createSongDto.discoverBackgroundUrl ?? null,
      discover_clip_start_seconds: discoverClipStartSeconds,
      discover_clip_end_seconds: discoverClipEndSeconds,
      discover_clip_duration_seconds: this.getDiscoverClipDuration(
        discoverClipStartSeconds,
        discoverClipEndSeconds,
      ),
    };
    const removeExplicitFlag = <T extends Record<string, unknown>>(
      payload: T,
    ) => {
      const { is_explicit, ...rest } = payload;
      return rest;
    };
    let explicitColumnMissing = false;

    const stripBeatColumns = <T extends Record<string, unknown>>(payload: T) => {
      const {
        product_kind: _pk,
        price_cents: _pc,
        is_for_sale: _fs,
        is_public: _ip,
        ...rest
      } = payload;
      return rest;
    };

    let insertRes = await supabase
      .from('songs')
      .insert(discoverInsertPayload)
      .select()
      .single();

    if (
      insertRes.error &&
      this.isMissingColumnError(insertRes.error, 'opt_in_pro_radio')
    ) {
      const { opt_in_pro_radio: _opr, ...withoutProRadio } =
        discoverInsertPayload as Record<string, unknown>;
      void _opr;
      insertRes = await supabase
        .from('songs')
        .insert(withoutProRadio)
        .select()
        .single();
    }

    if (
      insertRes.error &&
      this.isMissingAnyColumnError(insertRes.error, [
        'product_kind',
        'price_cents',
        'is_for_sale',
        'is_public',
      ])
    ) {
      insertRes = await supabase
        .from('songs')
        .insert(stripBeatColumns(discoverInsertPayload))
        .select()
        .single();
    }

    if (
      insertRes.error &&
      this.isMissingColumnError(insertRes.error, 'is_explicit')
    ) {
      explicitColumnMissing = true;
      insertRes = await supabase
        .from('songs')
        .insert(removeExplicitFlag(discoverInsertPayload))
        .select()
        .single();
    }

    // Backward-compatible fallback when production DB has not applied Discover migration.
    if (
      insertRes.error &&
      this.isMissingAnyColumnError(insertRes.error, [
        'discover_enabled',
        'discover_clip_url',
        'discover_background_url',
        'discover_clip_start_seconds',
        'discover_clip_end_seconds',
        'discover_clip_duration_seconds',
      ])
    ) {
      const discoverFallbackPayload = explicitColumnMissing
        ? removeExplicitFlag(baseInsertPayload)
        : baseInsertPayload;
      insertRes = await supabase
        .from('songs')
        .insert(discoverFallbackPayload)
        .select()
        .single();
    }

    // Backward-compatible fallback when production DB has not applied artist origin migration.
    if (
      insertRes.error &&
      this.isMissingAnyColumnError(insertRes.error, [
        'artist_origin_city',
        'artist_origin_state',
      ])
    ) {
      const payloadWithoutOrigin = this.isMissingAnyColumnError(
        insertRes.error,
        [
          'discover_enabled',
          'discover_clip_url',
          'discover_background_url',
          'discover_clip_start_seconds',
          'discover_clip_end_seconds',
          'discover_clip_duration_seconds',
        ],
      )
        ? legacyBaseInsertPayload
        : explicitColumnMissing
          ? removeExplicitFlag(legacyDiscoverInsertPayload)
          : legacyDiscoverInsertPayload;
      insertRes = await supabase
        .from('songs')
        .insert(payloadWithoutOrigin)
        .select()
        .single();
    }

    if (insertRes.error) {
      throw new Error(`Failed to create song: ${insertRes.error.message}`);
    }

    // Screen the upload for copyright infringement in the background.
    // Non-blocking: a match auto-rejects the song and notifies the artist.
    this.copyrightService.queueCheck(
      insertRes.data?.id,
      insertRes.data?.audio_url,
    );

    // Render the 30-second preview sample in the background so the artist page
    // and Liked library can preview without exposing the full track.
    if (insertRes.data?.id) {
      this.generateSampleInBackground(insertRes.data.id);
      if (needsBackgroundDiscoverClip) {
        this.generateDiscoverClipInBackground(insertRes.data.id);
      }
    }

    // Save lyrics and queue automatic caption alignment (non-blocking, like
    // sample generation). Failures never affect the upload itself.
    const lyricsPlainText = (createSongDto.lyricsPlainText ?? '').trim();
    const newSongId = insertRes.data?.id as string | undefined;
    if (newSongId && !lyricsPlainText) {
      // No lyrics supplied: auto-caption fallback transcribes the audio
      // (speech-to-text) and stores the result flagged as auto-generated.
      this.lyricsService.transcribeLyricsInBackground(newSongId);
    }
    if (newSongId && lyricsPlainText) {
      void this.lyricsService
        .upsertLyrics(newSongId, { plainText: lyricsPlainText })
        .catch((err) => {
          this.logger.warn(
            `Failed to save lyrics for new song ${newSongId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
    }

    // Notify listeners who follow this artist about the new upload.
    if (newSongId) {
      const stationIds = Array.isArray(insertRes.data?.station_ids)
        ? (insertRes.data.station_ids as string[])
        : insertRes.data?.station_id
          ? [String(insertRes.data.station_id)]
          : [];
      const artistName =
        (insertRes.data?.artist_name as string | undefined) ||
        createSongDto.artistName ||
        user.display_name ||
        'An artist';
      const songTitle =
        (insertRes.data?.title as string | undefined) ||
        createSongDto.title ||
        'a new song';

      void this.pushNotificationService
        .notifyFollowersArtistNewUpload({
          artistId: userId,
          artistName,
          songId: newSongId,
          songTitle,
          stationIds,
        })
        .catch((err) => {
          this.logger.warn(
            `Follower new-upload fanout failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });

      // Admins need a review alert whenever the song lands in pending.
      const createdStatus = String(insertRes.data?.status ?? '');
      if (createdStatus === 'pending') {
        void this.notifyAdminsOfPendingUpload({
          artistId: userId,
          artistName,
          artistEmail: user.email ?? null,
          songId: newSongId,
          songTitle,
          stationIds,
        }).catch((err) => {
          this.logger.warn(
            `Admin new-upload fanout failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        });
      }
    }

    return insertRes.data;
  }

  private getAdminAllowlistEmails(): string[] {
    const raw = process.env.ADMIN_EMAILS || '';
    if (!raw.trim()) return [];
    return raw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
  }

  private async notifyAdminsOfPendingUpload(params: {
    artistId: string;
    artistName: string;
    artistEmail?: string | null;
    songId: string;
    songTitle: string;
    stationIds: string[];
  }): Promise<void> {
    await this.pushNotificationService.notifyAdminsNewSongUpload(params);

    const supabase = getSupabaseClient();
    const { data: admins } = await supabase
      .from('users')
      .select('email')
      .eq('role', 'admin');
    const emails = new Set<string>();
    for (const admin of admins ?? []) {
      const email = (admin.email || '').trim().toLowerCase();
      if (email) emails.add(email);
    }
    for (const email of this.getAdminAllowlistEmails()) {
      emails.add(email);
    }

    await Promise.allSettled(
      [...emails].map((to) =>
        this.emailService.sendAdminNewSongUploadEmail(to, {
          songId: params.songId,
          songTitle: params.songTitle,
          artistName: params.artistName,
          artistEmail: params.artistEmail,
        }),
      ),
    );
  }

  async publishSongToDiscover(
    requesterUserId: string,
    requesterRole: string | null | undefined,
    songId: string,
    params: {
      clipStartSeconds: number;
      clipEndSeconds: number;
      discoverBackgroundUrl?: string;
    },
  ) {
    const supabase = getSupabaseClient();
    const { data: song, error: songError } = await supabase
      .from('songs')
      .select('id, artist_id, title, audio_url, artwork_url')
      .eq('id', songId)
      .single();
    if (songError || !song) {
      throw new NotFoundException('Song not found');
    }
    const isAdmin = requesterRole === 'admin';
    if (!isAdmin && song.artist_id !== requesterUserId) {
      throw new ForbiddenException(
        'You can only publish songs from your own library',
      );
    }
    if (!song.audio_url) {
      throw new BadRequestException('Song has no audio source');
    }

    // Round to the nearest half-second so the 0.5s nudges in the editor persist.
    const roundHalf = (n: number) => Math.round(n * 2) / 2;
    const start = roundHalf(Number(params.clipStartSeconds));
    const end = roundHalf(Number(params.clipEndSeconds));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new BadRequestException(
        'clipStartSeconds and clipEndSeconds must be valid and end must be greater than start',
      );
    }
    if (start < 0 || end - start > this.discoverMaxClipSeconds) {
      throw new BadRequestException(
        `Discover clip range must be between 0 and ${this.discoverMaxClipSeconds} seconds`,
      );
    }

    const discoverClipUrl = await this.createTrimmedDiscoverClip({
      sourceUrl: song.audio_url,
      artistId: song.artist_id,
      songKey: song.id,
      startSeconds: start,
      endSeconds: end,
    });
    const discoverBackgroundUrl =
      params.discoverBackgroundUrl?.trim() || song.artwork_url || null;
    const clipDuration = Math.round((end - start) * 100) / 100;

    const { data: updated, error: updateError } = await supabase
      .from('songs')
      .update({
        discover_enabled: true,
        discover_clip_url: discoverClipUrl,
        discover_background_url: discoverBackgroundUrl,
        discover_clip_start_seconds: start,
        discover_clip_end_seconds: end,
        discover_clip_duration_seconds: clipDuration,
        updated_at: new Date().toISOString(),
      })
      .eq('id', songId)
      .select(
        'id, title, discover_enabled, discover_clip_url, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_clip_duration_seconds',
      )
      .single();
    if (updateError) {
      throw new BadRequestException(
        `Failed to publish discover clip: ${updateError.message}`,
      );
    }

    return {
      id: updated.id,
      title: updated.title,
      discoverEnabled: updated.discover_enabled ?? false,
      discoverClipUrl:
        (await signSongAudioUrl(updated.discover_clip_url ?? null)) ?? null,
      discoverBackgroundUrl: updated.discover_background_url ?? null,
      discoverClipStartSeconds: updated.discover_clip_start_seconds ?? null,
      discoverClipEndSeconds: updated.discover_clip_end_seconds ?? null,
      discoverClipDurationSeconds:
        updated.discover_clip_duration_seconds ?? null,
    };
  }

  async getSongById(songId: string) {
    const supabase = getSupabaseClient();

    const { data, error } = await supabase
      .from('songs')
      .select('*')
      .eq('id', songId)
      .single();

    if (error || !data) {
      throw new NotFoundException('Song not found');
    }

    // Sign the freely previewable assets (30s sample + discover clip). The full
    // `audio_url` is intentionally left unsigned so it stays gated behind the
    // purchase-checked /songs/:id/stream and /download endpoints.
    return {
      ...data,
      sample_url:
        (await signSongAudioUrl((data as any).sample_url ?? null)) ?? null,
      discover_clip_url:
        (await signSongAudioUrl((data as any).discover_clip_url ?? null)) ??
        null,
    };
  }

  /**
   * Public homepage showcase: trending approved songs (with a playable Discover
   * clip), the artists behind them, and an overall "temperature" reading.
   * Marked public so the logged-out marketing homepage can render real data.
   */
  async getPublicTrending(limitInput = 10): Promise<{
    songs: Array<{
      id: string;
      title: string;
      artistId: string | null;
      artistName: string;
      artworkUrl: string | null;
      clipUrl: string | null;
      clipDurationSeconds: number;
      durationSeconds: number | null;
      likeCount: number;
      playCount: number;
      earsReached: number;
      temperaturePercent: number;
    }>;
    artists: Array<{
      id: string;
      displayName: string;
      avatarUrl: string | null;
      songCount: number;
      likeCount: number;
      playCount: number;
      earsReached: number;
    }>;
    temperature: { average: number; top: number };
  }> {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(1, limitInput || 10), 24);
    const cached = this.trendingCache;
    if (
      cached &&
      cached.limit === limit &&
      Date.now() - cached.at < 60_000
    ) {
      return cached.value as Awaited<ReturnType<SongsService['getPublicTrending']>>;
    }

    const { data: rows, error } = await supabase
      .from('songs')
      .select(
        'id, title, artist_name, artist_id, artwork_url, discover_clip_url, discover_clip_start_seconds, discover_clip_end_seconds, sample_url, duration_seconds, like_count, play_count, profile_play_count',
      )
      .eq('status', 'approved')
      .or('discover_clip_url.not.is.null,sample_url.not.is.null')
      .limit(200);

    if (error) {
      this.logger.warn(`getPublicTrending: failed to load songs: ${error.message}`);
      return { songs: [], artists: [], temperature: { average: 50, top: 50 } };
    }

    const allSongs = (rows ?? []) as Array<{
      id: string;
      title: string;
      artist_name: string;
      artist_id: string | null;
      artwork_url: string | null;
      discover_clip_url: string | null;
      discover_clip_start_seconds: number | null;
      discover_clip_end_seconds: number | null;
      sample_url: string | null;
      duration_seconds: number | null;
      like_count: number | null;
      play_count: number | null;
      profile_play_count: number | null;
    }>;

    // Rank by ears reached (unique people) plus likes — not raw play counts.
    const allSongIds = allSongs.map((s) => s.id);
    const [earsBySong, listensBySong] = await Promise.all([
      this.getEarsReachedBySongId(allSongIds),
      this.getListenCountBySongId(allSongIds),
    ]);

    const score = (s: (typeof allSongs)[number]) =>
      (earsBySong.get(s.id) ?? 0) + (s.like_count ?? 0) * 5;

    const ranked = [...allSongs]
      .sort((a, b) => score(b) - score(a))
      .slice(0, limit);

    const songIds = ranked.map((s) => s.id);
    const temperatureBySong = await this.getTemperatureBySongId(songIds);

    const songs = await Promise.all(
      ranked.map(async (s) => {
        const rawClip = s.discover_clip_url ?? s.sample_url ?? null;
        return {
          id: s.id,
          title: s.title,
          artistId: s.artist_id,
          artistName: s.artist_name,
          artworkUrl: s.artwork_url,
          clipUrl: (await signSongAudioUrl(rawClip)) ?? null,
          clipDurationSeconds: s.discover_clip_url
            ? this.getDiscoverClipDuration(
                s.discover_clip_start_seconds,
                s.discover_clip_end_seconds,
              )
            : 30,
          durationSeconds: s.duration_seconds,
          likeCount: s.like_count ?? 0,
          playCount: (s.play_count ?? 0) + (s.profile_play_count ?? 0),
          listens: listensBySong.get(s.id) ?? earsBySong.get(s.id) ?? 0,
          earsReached: earsBySong.get(s.id) ?? 0,
          temperaturePercent: temperatureBySong.get(s.id) ?? 50,
        };
      }),
    );

    // Aggregate the artists behind the trending songs, ranked by the same
    // ears-reached + likes metric (no raw plays) used for songs above.
    const artistAgg = new Map<
      string,
      {
        likeCount: number;
        playCount: number;
        earsReached: number;
        listens: number;
        songCount: number;
        name: string;
      }
    >();
    for (const s of allSongs) {
      if (!s.artist_id) continue;
      const current = artistAgg.get(s.artist_id) ?? {
        likeCount: 0,
        playCount: 0,
        earsReached: 0,
        listens: 0,
        songCount: 0,
        name: s.artist_name,
      };
      current.likeCount += s.like_count ?? 0;
      current.playCount += (s.play_count ?? 0) + (s.profile_play_count ?? 0);
      current.earsReached += earsBySong.get(s.id) ?? 0;
      current.listens +=
        listensBySong.get(s.id) ?? earsBySong.get(s.id) ?? 0;
      current.songCount += 1;
      artistAgg.set(s.artist_id, current);
    }

    const artistScore = (agg: {
      likeCount: number;
      earsReached: number;
    }) => agg.earsReached + agg.likeCount * 5;

    const topArtistEntries = [...artistAgg.entries()]
      .sort((a, b) => artistScore(b[1]) - artistScore(a[1]))
      .slice(0, Math.min(limit, 12));

    const artistIds = topArtistEntries.map(([id]) => id);
    const avatarById = new Map<string, { displayName: string | null; avatarUrl: string | null }>();
    if (artistIds.length > 0) {
      const { data: users } = await supabase
        .from('users')
        .select('id, display_name, avatar_url')
        .in('id', artistIds);
      for (const u of (users ?? []) as Array<{
        id: string;
        display_name: string | null;
        avatar_url: string | null;
      }>) {
        avatarById.set(u.id, {
          displayName: u.display_name,
          avatarUrl: u.avatar_url,
        });
      }
    }

    const artists = topArtistEntries.map(([id, agg]) => ({
      id,
      displayName: avatarById.get(id)?.displayName || agg.name || 'Artist',
      avatarUrl: avatarById.get(id)?.avatarUrl ?? null,
      songCount: agg.songCount,
      likeCount: agg.likeCount,
      playCount: agg.playCount,
      listens: agg.listens,
      earsReached: agg.earsReached,
    }));

    const temps = songs.map((s) => s.temperaturePercent);
    const average = temps.length
      ? Math.round(temps.reduce((sum, t) => sum + t, 0) / temps.length)
      : 50;
    const top = temps.length ? Math.max(...temps) : 50;

    const value = { songs, artists, temperature: { average, top } };
    this.trendingCache = { limit, at: Date.now(), value };
    return value;
  }

  /**
   * Best-effort temperature lookup from the cached `song_temperature` table.
   * Returns an empty map if the table is unavailable (callers default to 50).
   */
  private async getTemperatureBySongId(
    songIds: string[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (songIds.length === 0) return result;
    const supabase = getSupabaseClient();
    try {
      const { data, error } = await supabase
        .from('song_temperature')
        .select('song_id, temperature_percent')
        .in('song_id', songIds);
      if (error || !data) return result;
      for (const row of data as Array<{
        song_id: string;
        temperature_percent: number | null;
      }>) {
        const value = Number(row.temperature_percent);
        if (Number.isFinite(value)) {
          result.set(row.song_id, Math.max(0, Math.min(100, Math.round(value))));
        }
      }
    } catch {
      // Table may not exist in this environment; callers fall back to baseline.
    }
    return result;
  }

  /**
   * Per-song unique "Ears Reached" via the get_song_ears_reached RPC. Mirrors
   * the platform-wide ears definition. Best-effort: returns an empty map if the
   * function is unavailable (callers default to 0).
   */
  async getEarsReachedBySongId(
    songIds: string[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (songIds.length === 0) return result;
    const supabase = getSupabaseClient();
    try {
      const { data, error } = await supabase.rpc('get_song_ears_reached', {
        p_song_ids: songIds,
      });
      if (error || !data) return result;
      for (const row of data as Array<{
        song_id: string;
        ears: number | string | null;
      }>) {
        const value = Number(row.ears);
        if (Number.isFinite(value)) {
          result.set(row.song_id, Math.max(0, Math.round(value)));
        }
      }
    } catch {
      // RPC may not exist in this environment; callers fall back to 0.
    }
    return result;
  }

  /**
   * Per-song unique listens (radio + profile + spotlight). Best-effort.
   */
  private async getListenCountBySongId(
    songIds: string[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (songIds.length === 0) return result;
    const supabase = getSupabaseClient();
    try {
      const { data, error } = await supabase.rpc('get_song_listen_count', {
        p_song_ids: songIds,
      });
      if (error || !data) return result;
      for (const row of data as Array<{
        song_id: string;
        listens: number | string | null;
      }>) {
        const value = Number(row.listens);
        if (Number.isFinite(value)) {
          result.set(row.song_id, Math.max(0, Math.round(value)));
        }
      }
    } catch {
      // RPC may not exist in this environment; callers fall back to ears/plays.
    }
    return result;
  }

  async getSongs(filters: {
    artistId?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }) {
    const supabase = getSupabaseClient();
    let query = supabase.from('songs').select('*');

    if (filters.artistId) {
      query = query.eq('artist_id', filters.artistId);
    }

    if (filters.status) {
      query = query.eq('status', filters.status);
    }

    query = query.order('created_at', { ascending: false });

    if (filters.limit) {
      query = query.limit(filters.limit);
    }

    if (filters.offset) {
      query = query.range(
        filters.offset,
        filters.offset + (filters.limit || 20) - 1,
      );
    }

    const { data, error } = await query;

    if (error) {
      throw new Error(`Failed to fetch songs: ${error.message}`);
    }

    // Sign previewable assets (sample + discover clip) so artist-page previews
    // work with the private bucket; leave the full `audio_url` unsigned so it
    // stays gated behind the purchase-checked stream/download endpoints.
    return Promise.all(
      (data ?? []).map(async (row: any) => ({
        ...row,
        sample_url: (await signSongAudioUrl(row.sample_url ?? null)) ?? null,
        discover_clip_url:
          (await signSongAudioUrl(row.discover_clip_url ?? null)) ?? null,
      })),
    );
  }

  async getDiscoverFeed(
    userId: string,
    limitInput = 12,
    cursor?: string,
    seed?: string,
    stationId?: string,
    genres?: string[],
  ): Promise<DiscoverFeedResponse> {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(1, limitInput), 30);
    const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    const maxPool = 3000;

    const swipesRes = await supabase
      .from('discover_swipes')
      .select('song_id, direction, updated_at')
      .eq('user_id', userId);
    if (
      swipesRes.error &&
      !this.isMissingTableError(swipesRes.error, 'discover_swipes')
    ) {
      throw new Error(
        `Failed to load discover swipes: ${swipesRes.error.message}`,
      );
    }
    const swipes = (swipesRes.data || []) as Array<{
      song_id: string;
      direction: string;
      updated_at?: string | null;
    }>;

    let rows: any[] = [];
    const requestedGenres = (genres ?? [])
      .map((genre) => genre.trim().toLowerCase())
      .filter(Boolean);
    const prefs = await this.discoverRanking.getPreferences(userId);
    const activeGenres = requestedGenres.length
      ? requestedGenres
      : prefs.selectedGenres;
    // A genre filter replaces the old single-station lock. Older clients that
    // still send only a station keep that narrower deck.
    const normalizedStationId =
      activeGenres.length > 0 ? null : stationId?.trim() || null;
    let songsDiscoverQuery = supabase
      .from('songs')
      .select(
        'id, artist_id, artist_name, title, artwork_url, discover_clip_url, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_enabled, status, created_at, station_id, station_ids, like_count, play_count',
      )
      .eq('status', 'approved')
      .eq('discover_enabled', true)
      .not('discover_clip_url', 'is', null);
    if (normalizedStationId) {
      songsDiscoverQuery = songsDiscoverQuery.or(
        `station_id.eq.${normalizedStationId},station_ids.cs.{${normalizedStationId}}`,
      );
    }
    const songsDiscoverRes = await songsDiscoverQuery
      .order('created_at', { ascending: false })
      .range(0, maxPool - 1);
    if (songsDiscoverRes.error) {
      if (
        this.isMissingAnyColumnError(songsDiscoverRes.error, [
          'discover_enabled',
          'discover_clip_url',
          'discover_background_url',
          'discover_clip_start_seconds',
          'discover_clip_end_seconds',
        ])
      ) {
        let songsLegacyQuery = supabase
          .from('songs')
          .select(
            'id, artist_id, artist_name, title, artwork_url, audio_url, status, created_at',
          )
          .eq('status', 'approved');
        if (normalizedStationId) {
          songsLegacyQuery = songsLegacyQuery.eq(
            'station_id',
            normalizedStationId,
          );
        }
        const songsLegacyRes = await songsLegacyQuery
          .order('created_at', { ascending: false })
          .range(0, maxPool - 1);
        if (songsLegacyRes.error) {
          throw new Error(
            `Failed to load discover feed: ${songsLegacyRes.error.message}`,
          );
        }
        rows = (songsLegacyRes.data || []).map((song: any) => ({
          ...song,
          discover_enabled: true,
          discover_clip_url: song.audio_url ?? null,
          discover_background_url: song.artwork_url ?? null,
          discover_clip_start_seconds: null,
          discover_clip_end_seconds: null,
        }));
      } else {
        throw new Error(
          `Failed to load discover feed: ${songsDiscoverRes.error.message}`,
        );
      }
    } else {
      rows = songsDiscoverRes.data || [];
    }

    const unseen = this.discoverRanking.excludeSwiped(rows || [], swipes, {
      deckResetAt: prefs.deckResetAt,
      fullResetAt: prefs.fullResetAt,
    });
    const filtered = this.discoverRanking.filterGenres(unseen, activeGenres);
    const randomizedRows = await this.discoverRanking.rankRows(
      userId,
      filtered,
      seed?.trim() || userId,
    );
    const pageRows = randomizedRows.slice(offset, offset + limit);

    const songIds = pageRows.map((r: any) => r.id);
    const artistIds = [...new Set(pageRows.map((r: any) => r.artist_id))];

    // Displayed "X likes" comes from the global `likes` table (single source of
    // truth). The user's own swipe-like state still comes from
    // `discover_song_likes` so we keep their swipe history when that table is
    // present; if it isn't deployed we fall back to global `likes` below.
    const [artistsRawRes, likesRawRes, myLikesRawRes] = await Promise.all([
      artistIds.length > 0
        ? supabase
            .from('users')
            .select('id, display_name, avatar_url, headline')
            .in('id', artistIds)
        : Promise.resolve({ data: [] as any[] }),
      songIds.length > 0
        ? supabase.from('likes').select('song_id').in('song_id', songIds)
        : Promise.resolve({ data: [] as any[] }),
      songIds.length > 0
        ? supabase
            .from('discover_song_likes')
            .select('song_id')
            .eq('user_id', userId)
            .in('song_id', songIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    let artistsData = artistsRawRes.data || [];
    if ((artistsRawRes as any).error) {
      if (
        this.isMissingAnyColumnError((artistsRawRes as any).error, [
          'headline',
          'avatar_url',
          'display_name',
        ])
      ) {
        const artistsLegacyRes = artistIds.length
          ? await supabase
              .from('users')
              .select('id, display_name')
              .in('id', artistIds)
          : ({ data: [] as any[], error: null } as any);
        if (artistsLegacyRes.error) {
          throw new Error(
            `Failed to load discover artists: ${artistsLegacyRes.error.message}`,
          );
        }
        artistsData = artistsLegacyRes.data || [];
      } else {
        throw new Error(
          `Failed to load discover artists: ${(artistsRawRes as any).error.message}`,
        );
      }
    }

    const likesError = (likesRawRes as any).error;
    const myLikesError = (myLikesRawRes as any).error;
    const myLikesTableMissing = this.isMissingTableError(
      myLikesError,
      'discover_song_likes',
    );

    if (likesError) {
      throw new Error(`Failed to load song likes: ${likesError.message}`);
    }
    if (myLikesError && !myLikesTableMissing) {
      throw new Error(
        `Failed to load discover swipe likes: ${myLikesError.message}`,
      );
    }

    let likesData: any[] = (likesRawRes as any).data || [];
    let myLikesData: any[] = (myLikesRawRes as any).data || [];
    if (myLikesTableMissing) {
      // Fallback: when the discover-specific likes table doesn't exist, treat a
      // global `likes` row as a swipe-like for the purposes of de-duplicating
      // the feed.
      const myLikesFallbackRes =
        songIds.length > 0
          ? await supabase
              .from('likes')
              .select('song_id')
              .eq('user_id', userId)
              .in('song_id', songIds)
          : ({ data: [] as any[], error: null } as any);
      if (myLikesFallbackRes.error) {
        throw new Error(
          `Failed to load discover likes fallback: ${myLikesFallbackRes.error.message}`,
        );
      }
      myLikesData = (myLikesFallbackRes.data || []) as any[];
    }

    const artistById = new Map(artistsData.map((u: any) => [u.id, u]));
    const likeCountBySongId = new Map<string, number>();
    for (const row of likesData) {
      const songId = row.song_id as string;
      likeCountBySongId.set(songId, (likeCountBySongId.get(songId) ?? 0) + 1);
    }
    const likedSongIds = new Set<string>(
      myLikesData.map((row: any) => row.song_id as string),
    );

    const items = await this.signDiscoverClipUrls(
      pageRows.map((song: any) =>
        this.toDiscoverCard(
          song,
          artistById.get(song.artist_id),
          likeCountBySongId,
          likedSongIds,
        ),
      ),
    );

    const nextCursor =
      randomizedRows.length > offset + limit ? String(offset + limit) : null;
    return { items, nextCursor };
  }

  async swipeDiscoverSong(
    userId: string,
    params: {
      songId: string;
      direction: 'left_skip' | 'right_like';
      decisionMs?: number;
      stationId?: string;
      listenMs?: number;
      clipDurationMs?: number;
      replayed?: boolean;
      muted?: boolean;
    },
  ): Promise<{ direction: 'left_skip' | 'right_like'; liked: boolean }> {
    const supabase = getSupabaseClient();
    const songDiscoverRes = await supabase
      .from('songs')
      .select(
        'id, artist_id, status, discover_enabled, discover_clip_url, station_id, station_ids',
      )
      .eq('id', params.songId)
      .single();
    let song: any = songDiscoverRes.data;
    let songError: any = songDiscoverRes.error;

    // Backward-compatible fallback if discover columns are not yet deployed.
    if (
      songError &&
      this.isMissingAnyColumnError(songError, [
        'discover_enabled',
        'discover_clip_url',
      ])
    ) {
      const songLegacyRes = await supabase
        .from('songs')
        .select('id, artist_id, status, audio_url, station_id')
        .eq('id', params.songId)
        .single();
      song = songLegacyRes.data
        ? {
            ...songLegacyRes.data,
            discover_enabled: true,
            discover_clip_url: (songLegacyRes.data as any).audio_url ?? null,
          }
        : null;
      songError = songLegacyRes.error;
    }

    if (songError || !song) throw new NotFoundException('Song not found');
    if (
      song.status !== 'approved' ||
      !song.discover_enabled ||
      !song.discover_clip_url
    ) {
      throw new ForbiddenException('Song is not available for Discover');
    }

    const normalizedStationId = params.stationId?.trim();
    if (normalizedStationId) {
      const matchesStation =
        song.station_id === normalizedStationId ||
        (Array.isArray(song.station_ids) &&
          song.station_ids.some(
            (id: unknown) =>
              typeof id === 'string' && id === normalizedStationId,
          ));
      if (!matchesStation) {
        throw new ForbiddenException(
          'Song is not available for this station Discover feed',
        );
      }
    }

    const decisionMs =
      params.decisionMs != null && Number.isFinite(params.decisionMs)
        ? Math.max(0, Math.min(params.decisionMs, 5 * 60 * 1000))
        : null;

    const { error: swipeError } = await supabase.from('discover_swipes').upsert(
      {
        user_id: userId,
        song_id: params.songId,
        artist_id: song.artist_id,
        direction: params.direction,
        decision_ms: decisionMs,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,song_id' },
    );
    if (
      swipeError &&
      !this.isMissingTableError(swipeError, 'discover_swipes')
    ) {
      throw new Error(`Failed to record swipe: ${swipeError.message}`);
    }

    const genreIds = genresForStations([
      song.station_id ?? '',
      ...(Array.isArray(song.station_ids) ? song.station_ids : []),
    ]);
    const clipMs =
      params.clipDurationMs != null && Number.isFinite(params.clipDurationMs)
        ? Math.max(0, params.clipDurationMs)
        : null;
    const listenMs =
      params.listenMs != null && Number.isFinite(params.listenMs)
        ? Math.max(0, params.listenMs)
        : null;
    void this.discoverRanking.recordEvent({
      userId,
      songId: params.songId,
      artistId: song.artist_id,
      eventType:
        params.direction === 'right_like' ? 'swipe_right_like' : 'swipe_left_skip',
      decisionMs: decisionMs,
      listenMs,
      clipDurationMs: clipMs,
      completionRatio:
        clipMs && listenMs != null ? Math.min(1, listenMs / clipMs) : null,
      muted: params.muted ?? null,
      genreIds,
    });
    if (params.replayed) {
      void this.discoverRanking.recordEvent({
        userId,
        songId: params.songId,
        artistId: song.artist_id,
        eventType: 'clip_replay',
        genreIds,
      });
    }

    if (params.direction === 'right_like') {
      const { data: existingDiscoverLike, error: existingDiscoverLikeError } =
        await supabase
          .from('discover_song_likes')
          .select('user_id')
          .eq('user_id', userId)
          .eq('song_id', params.songId)
          .maybeSingle();
      const discoverLikesMissing = this.isMissingTableError(
        existingDiscoverLikeError,
        'discover_song_likes',
      );
      if (existingDiscoverLikeError && !discoverLikesMissing) {
        throw new Error(
          `Failed to check discover like status: ${existingDiscoverLikeError.message}`,
        );
      }

      let alreadyLiked = !!existingDiscoverLike;
      if (discoverLikesMissing) {
        const { data: existingLike, error: existingLikeError } = await supabase
          .from('likes')
          .select('id')
          .eq('user_id', userId)
          .eq('song_id', params.songId)
          .maybeSingle();
        if (existingLikeError) {
          throw new Error(
            `Failed to check discover like fallback status: ${existingLikeError.message}`,
          );
        }
        alreadyLiked = !!existingLike;
      }

      const { error: likeError } = await supabase
        .from('discover_song_likes')
        .upsert(
          {
            user_id: userId,
            song_id: params.songId,
            artist_id: song.artist_id,
          },
          { onConflict: 'user_id,song_id' },
        );
      if (
        likeError &&
        this.isMissingTableError(likeError, 'discover_song_likes')
      ) {
        await this.upsertCoreLikeWithFallback(
          userId,
          params.songId,
          song.artist_id,
        );
      } else if (likeError) {
        throw new Error(`Failed to save discover like: ${likeError.message}`);
      }
      if (!alreadyLiked) {
        await this.maybeNotifyArtistLike(userId, params.songId);
      }
      return { direction: params.direction, liked: true };
    }

    await this.removeDiscoverLike(userId, params.songId);
    return { direction: params.direction, liked: false };
  }

  async removeDiscoverLike(userId: string, songId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error: unlikeError } = await supabase
      .from('discover_song_likes')
      .delete()
      .eq('user_id', userId)
      .eq('song_id', songId);
    if (
      unlikeError &&
      this.isMissingTableError(unlikeError, 'discover_song_likes')
    ) {
      const { error: fallbackUnlikeError } = await supabase
        .from('likes')
        .delete()
        .eq('user_id', userId)
        .eq('song_id', songId);
      if (fallbackUnlikeError) {
        throw new Error(
          `Failed to remove discover like fallback: ${fallbackUnlikeError.message}`,
        );
      }
    } else if (unlikeError) {
      throw new Error(`Failed to remove discover like: ${unlikeError.message}`);
    }
  }

  async clearDiscoverLikedList(userId: string): Promise<{ removed: number }> {
    const supabase = getSupabaseClient();
    const { data: rows, error: likesError } = await supabase
      .from('discover_song_likes')
      .select('song_id')
      .eq('user_id', userId);

    if (
      likesError &&
      !this.isMissingTableError(likesError, 'discover_song_likes')
    ) {
      throw new Error(
        `Failed to load discover likes for clear: ${likesError.message}`,
      );
    }

    if (this.isMissingTableError(likesError, 'discover_song_likes')) {
      const { data: fallbackRows, error: fallbackLoadError } = await supabase
        .from('likes')
        .select('song_id')
        .eq('user_id', userId);
      if (fallbackLoadError) {
        throw new Error(
          `Failed to load discover likes fallback for clear: ${fallbackLoadError.message}`,
        );
      }

      const { error: fallbackDeleteError } = await supabase
        .from('likes')
        .delete()
        .eq('user_id', userId);
      if (fallbackDeleteError) {
        throw new Error(
          `Failed to clear discover likes fallback: ${fallbackDeleteError.message}`,
        );
      }
      return { removed: (fallbackRows || []).length };
    }

    const { error: deleteError } = await supabase
      .from('discover_song_likes')
      .delete()
      .eq('user_id', userId);
    if (deleteError) {
      throw new Error(`Failed to clear discover likes: ${deleteError.message}`);
    }
    return { removed: (rows || []).length };
  }

  async removeDiscoverSwipe(userId: string, songId: string): Promise<void> {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('discover_swipes')
      .delete()
      .eq('user_id', userId)
      .eq('song_id', songId);
    if (error && !this.isMissingTableError(error, 'discover_swipes')) {
      throw new Error(`Failed to remove discover swipe: ${error.message}`);
    }
  }

  async listDiscoverGenres(userId: string) {
    return this.discoverRanking.listGenres(userId);
  }

  async saveDiscoverGenres(userId: string, genres: string[]) {
    const selectedGenres = await this.discoverRanking.saveSelectedGenres(
      userId,
      genres,
    );
    return { selectedGenres };
  }

  async recordDiscoverEvent(
    userId: string,
    body: {
      songId: string;
      eventType: string;
      artistId?: string;
      decisionMs?: number;
      listenMs?: number;
      clipDurationMs?: number;
      completionRatio?: number;
      muted?: boolean;
      genreIds?: string[];
    },
  ): Promise<{ ok: true }> {
    await this.discoverRanking.recordEvent({
      userId,
      songId: body.songId,
      artistId: body.artistId,
      eventType: body.eventType,
      decisionMs: body.decisionMs,
      listenMs: body.listenMs,
      clipDurationMs: body.clipDurationMs,
      completionRatio: body.completionRatio,
      muted: body.muted,
      genreIds: body.genreIds,
    });
    return { ok: true };
  }

  async resetDiscoverDeck(
    userId: string,
    mode: 'keep_preferences' | 'full_reset',
  ) {
    return this.discoverRanking.resetDeck(userId, mode);
  }

  async clearDiscoverSwipes(userId: string): Promise<{ removed: number }> {
    // Full reset keeps swipe rows for artist analytics. full_reset_at is what
    // lets those songs show up in the deck again.
    await this.discoverRanking.resetDeck(userId, 'full_reset');
    return { removed: 0 };
  }

  async getDiscoverLikedList(
    userId: string,
    limitInput = 50,
    offsetInput = 0,
  ): Promise<{ items: DiscoverLikedListItem[]; total: number }> {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(1, limitInput), 100);
    const offset = Math.max(0, offsetInput);

    let likes: Array<{
      song_id: string;
      created_at?: string | null;
      liked_at?: string | null;
    }> | null = null;
    let count: number | null = null;

    const likesCreatedAtRes = await supabase
      .from('discover_song_likes')
      .select('song_id, created_at', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (likesCreatedAtRes.error) {
      if (
        this.isMissingTableError(likesCreatedAtRes.error, 'discover_song_likes')
      ) {
        const likesFallbackRes = await supabase
          .from('likes')
          .select('song_id, created_at', { count: 'exact' })
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .range(offset, offset + limit - 1);
        if (likesFallbackRes.error) {
          throw new Error(
            `Failed to load discover likes fallback: ${likesFallbackRes.error.message}`,
          );
        }
        likes = (likesFallbackRes.data || []) as Array<{
          song_id: string;
          created_at?: string | null;
        }>;
        count = likesFallbackRes.count ?? null;
      } else if (
        this.isMissingColumnError(likesCreatedAtRes.error, 'created_at')
      ) {
        const likesLegacyRes = await supabase
          .from('discover_song_likes')
          .select('song_id, liked_at', { count: 'exact' })
          .eq('user_id', userId)
          .order('liked_at', { ascending: false })
          .range(offset, offset + limit - 1);
        if (likesLegacyRes.error) {
          throw new Error(
            `Failed to load discover likes: ${likesLegacyRes.error.message}`,
          );
        }
        likes = (likesLegacyRes.data || []) as Array<{
          song_id: string;
          liked_at?: string | null;
        }>;
        count = likesLegacyRes.count ?? null;
      } else {
        throw new Error(
          `Failed to load discover likes: ${likesCreatedAtRes.error.message}`,
        );
      }
    } else {
      likes = (likesCreatedAtRes.data || []) as Array<{
        song_id: string;
        created_at?: string | null;
      }>;
      count = likesCreatedAtRes.count ?? null;
    }

    if (!likes?.length) return { items: [], total: count ?? 0 };

    const songIds = likes.map((l) => l.song_id);
    const likedAtBySongId = new Map(
      likes.map((l) => [
        l.song_id,
        l.created_at ?? l.liked_at ?? new Date().toISOString(),
      ]),
    );

    let songs: any[] = [];
    const songsDiscoverRes = await supabase
      .from('songs')
      .select(
        'id, artist_id, artist_name, title, artwork_url, discover_clip_url, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_enabled, status',
      )
      .in('id', songIds)
      .eq('status', 'approved')
      .eq('discover_enabled', true)
      .not('discover_clip_url', 'is', null);
    if (songsDiscoverRes.error) {
      if (
        this.isMissingAnyColumnError(songsDiscoverRes.error, [
          'discover_enabled',
          'discover_clip_url',
          'discover_background_url',
          'discover_clip_start_seconds',
          'discover_clip_end_seconds',
        ])
      ) {
        // Schema fallback for partially migrated environments.
        const songsLegacyRes = await supabase
          .from('songs')
          .select(
            'id, artist_id, artist_name, title, artwork_url, audio_url, status',
          )
          .in('id', songIds)
          .eq('status', 'approved');
        if (songsLegacyRes.error) {
          throw new Error(
            `Failed to load discover songs: ${songsLegacyRes.error.message}`,
          );
        }
        songs = (songsLegacyRes.data || []).map((song) => ({
          ...song,
          discover_enabled: true,
          discover_clip_url: (song as any).audio_url ?? null,
          discover_background_url: (song as any).artwork_url ?? null,
          discover_clip_start_seconds: null,
          discover_clip_end_seconds: null,
        }));
      } else {
        throw new Error(
          `Failed to load discover songs: ${songsDiscoverRes.error.message}`,
        );
      }
    } else {
      songs = songsDiscoverRes.data || [];
    }

    const artistIds = [
      ...new Set((songs || []).map((s: any) => s.artist_id as string)),
    ];
    // Use the global `likes` table as the source of truth for the displayed
    // "X likes" count so the social feed agrees with the rest of the site.
    // Falls back to the discover-specific table only if `likes` is unavailable.
    const fetchLikeCounts = async () => {
      if (songIds.length === 0) return { data: [] as any[], error: null } as any;
      const res = await supabase
        .from('likes')
        .select('song_id')
        .in('song_id', songIds);
      if (!res.error) return res;
      const fallback = await supabase
        .from('discover_song_likes')
        .select('song_id')
        .in('song_id', songIds);
      return fallback;
    };

    const [artistsRawRes, likeCountsRes] = await Promise.all([
      artistIds.length > 0
        ? supabase
            .from('users')
            .select('id, display_name, avatar_url, headline')
            .in('id', artistIds)
        : Promise.resolve({ data: [] as any[], error: null } as any),
      fetchLikeCounts(),
    ]);

    let artistsRes = artistsRawRes;
    if (artistsRawRes?.error) {
      if (
        this.isMissingAnyColumnError(artistsRawRes.error, [
          'headline',
          'avatar_url',
          'display_name',
        ])
      ) {
        const artistsLegacyRes = artistIds.length
          ? await supabase
              .from('users')
              .select('id, display_name')
              .in('id', artistIds)
          : ({ data: [] as any[], error: null } as any);
        if (artistsLegacyRes.error) {
          throw new Error(
            `Failed to load discover artists: ${artistsLegacyRes.error.message}`,
          );
        }
        artistsRes = artistsLegacyRes;
      } else {
        throw new Error(
          `Failed to load discover artists: ${artistsRawRes.error.message}`,
        );
      }
    }

    const artistById = new Map(
      (artistsRes.data || []).map((u: any) => [u.id, u]),
    );
    const likeCountBySongId = new Map<string, number>();
    for (const row of likeCountsRes.data || []) {
      const id = row.song_id as string;
      likeCountBySongId.set(id, (likeCountBySongId.get(id) ?? 0) + 1);
    }
    const likedSongIds = new Set(songIds);
    const songById = new Map((songs || []).map((s: any) => [s.id, s]));

    const ordered = await this.signDiscoverClipUrls(
      songIds
        .map((songId) => songById.get(songId))
        .filter(Boolean)
        .map((song: any) => ({
          ...this.toDiscoverCard(
            song,
            artistById.get(song.artist_id),
            likeCountBySongId,
            likedSongIds,
          ),
          likedAt: likedAtBySongId.get(song.id) ?? new Date().toISOString(),
        })),
    );

    return { items: ordered, total: count ?? ordered.length };
  }

  /**
   * Artist profiles for anyone the viewer has liked at least one song from
   * (Discover swipe likes, falling back to global `likes` when needed).
   * Powers the Discover → Artists tab.
   */
  async getDiscoverLikedArtists(
    userId: string,
    limitInput = 50,
    offsetInput = 0,
  ): Promise<{
    items: Array<{
      userId: string;
      displayName: string | null;
      username: string | null;
      avatarUrl: string | null;
      headline: string | null;
      likedSongCount: number;
      lastLikedAt: string | null;
    }>;
    total: number;
  }> {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(1, limitInput), 100);
    const offset = Math.max(0, offsetInput);

    // Prefer Discover swipe likes; also include radio/global likes so "liked
    // at least one of their songs" covers both surfaces.
    let likedRows: Array<{ song_id: string; liked_at: string | null }> = [];

    const discoverLikesRes = await supabase
      .from('discover_song_likes')
      .select('song_id, created_at')
      .eq('user_id', userId);
    if (
      discoverLikesRes.error &&
      !this.isMissingTableError(discoverLikesRes.error, 'discover_song_likes')
    ) {
      throw new Error(
        `Failed to load discover likes: ${discoverLikesRes.error.message}`,
      );
    }
    if (!discoverLikesRes.error) {
      likedRows = (discoverLikesRes.data || []).map((r: any) => ({
        song_id: r.song_id as string,
        liked_at: (r.created_at as string | null) ?? null,
      }));
    }

    const globalLikesRes = await supabase
      .from('likes')
      .select('song_id, created_at')
      .eq('user_id', userId);
    if (!globalLikesRes.error) {
      for (const r of globalLikesRes.data || []) {
        likedRows.push({
          song_id: r.song_id as string,
          liked_at: (r.created_at as string | null) ?? null,
        });
      }
    } else if (
      likedRows.length === 0 &&
      !this.isMissingTableError(globalLikesRes.error, 'likes')
    ) {
      throw new Error(
        `Failed to load song likes: ${globalLikesRes.error.message}`,
      );
    }

    if (!likedRows.length) {
      return { items: [], total: 0 };
    }

    const songIds = [...new Set(likedRows.map((r) => r.song_id).filter(Boolean))];
    const songsRes = await supabase
      .from('songs')
      .select('id, artist_id')
      .in('id', songIds);
    if (songsRes.error) {
      throw new Error(
        `Failed to load liked songs for artists: ${songsRes.error.message}`,
      );
    }

    const artistIdBySong = new Map<string, string>();
    for (const s of songsRes.data || []) {
      if (s.id && s.artist_id) {
        artistIdBySong.set(s.id as string, s.artist_id as string);
      }
    }

    const artistAgg = new Map<
      string,
      { likedSongIds: Set<string>; lastLikedAt: string | null }
    >();
    for (const row of likedRows) {
      const artistId = artistIdBySong.get(row.song_id);
      if (!artistId || artistId === userId) continue;
      const agg = artistAgg.get(artistId) ?? {
        likedSongIds: new Set<string>(),
        lastLikedAt: null,
      };
      agg.likedSongIds.add(row.song_id);
      if (
        row.liked_at &&
        (!agg.lastLikedAt || row.liked_at > agg.lastLikedAt)
      ) {
        agg.lastLikedAt = row.liked_at;
      }
      artistAgg.set(artistId, agg);
    }

    const ranked = [...artistAgg.entries()]
      .map(([artistId, agg]) => ({
        artistId,
        likedSongCount: agg.likedSongIds.size,
        lastLikedAt: agg.lastLikedAt,
      }))
      .sort((a, b) => {
        const ta = a.lastLikedAt ?? '';
        const tb = b.lastLikedAt ?? '';
        if (ta !== tb) return tb.localeCompare(ta);
        return b.likedSongCount - a.likedSongCount;
      });

    const total = ranked.length;
    const page = ranked.slice(offset, offset + limit);
    const pageIds = page.map((p) => p.artistId);
    if (!pageIds.length) return { items: [], total };

    // Fallback omit username/headline when older DBs lack those columns.
    // Use a loose row type so the narrow select remains assignable.
    type LikedArtistUserRow = {
      id: string;
      display_name: string | null;
      username?: string | null;
      avatar_url: string | null;
      headline?: string | null;
    };
    let usersRes = await supabase
      .from('users')
      .select('id, display_name, username, avatar_url, headline')
      .in('id', pageIds);
    let users: LikedArtistUserRow[] = (usersRes.data ||
      []) as LikedArtistUserRow[];
    if (
      usersRes.error &&
      this.isMissingAnyColumnError(usersRes.error, ['username', 'headline'])
    ) {
      const fallback = await supabase
        .from('users')
        .select('id, display_name, avatar_url')
        .in('id', pageIds);
      if (fallback.error) {
        throw new Error(
          `Failed to load liked artists: ${fallback.error.message}`,
        );
      }
      users = (fallback.data || []) as LikedArtistUserRow[];
    } else if (usersRes.error) {
      throw new Error(
        `Failed to load liked artists: ${usersRes.error.message}`,
      );
    }

    const userById = new Map(users.map((u) => [u.id, u]));

    const items = page
      .map((p) => {
        const u = userById.get(p.artistId);
        if (!u) return null;
        return {
          userId: p.artistId,
          displayName: (u.display_name as string | null) ?? null,
          username: (u.username as string | null) ?? null,
          avatarUrl: (u.avatar_url as string | null) ?? null,
          headline: (u.headline as string | null) ?? null,
          likedSongCount: p.likedSongCount,
          lastLikedAt: p.lastLikedAt,
        };
      })
      .filter(Boolean) as Array<{
      userId: string;
      displayName: string | null;
      username: string | null;
      avatarUrl: string | null;
      headline: string | null;
      likedSongCount: number;
      lastLikedAt: string | null;
    }>;

    return { items, total };
  }

  /**
   * Liked or disliked Discover history for the Library tab.
   * `right_like` → discover likes; `left_skip` → skip swipes.
   */
  async getDiscoverHistory(
    userId: string,
    direction: 'left_skip' | 'right_like',
    limitInput = 50,
    offsetInput = 0,
  ): Promise<{
    items: Array<DiscoverLikedListItem & { direction: 'left_skip' | 'right_like' }>;
    total: number;
  }> {
    if (direction === 'right_like') {
      const liked = await this.getDiscoverLikedList(
        userId,
        limitInput,
        offsetInput,
      );
      return {
        items: liked.items.map((item) => ({
          ...item,
          direction: 'right_like' as const,
        })),
        total: liked.total,
      };
    }

    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(1, limitInput), 100);
    const offset = Math.max(0, offsetInput);

    const swipesRes = await supabase
      .from('discover_swipes')
      .select('song_id, direction, created_at, updated_at', { count: 'exact' })
      .eq('user_id', userId)
      .eq('direction', 'left_skip')
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (swipesRes.error) {
      if (this.isMissingTableError(swipesRes.error, 'discover_swipes')) {
        return { items: [], total: 0 };
      }
      throw new Error(
        `Failed to load discover skips: ${swipesRes.error.message}`,
      );
    }

    const swipes = (swipesRes.data || []) as Array<{
      song_id: string;
      direction: string;
      created_at?: string | null;
      updated_at?: string | null;
    }>;
    const total = swipesRes.count ?? swipes.length;
    if (!swipes.length) return { items: [], total: total ?? 0 };

    const songIds = swipes.map((s) => s.song_id);
    const swipedAtBySongId = new Map(
      swipes.map((s) => [
        s.song_id,
        s.updated_at ?? s.created_at ?? new Date().toISOString(),
      ]),
    );

    const songsRes = await supabase
      .from('songs')
      .select(
        'id, artist_id, artist_name, title, artwork_url, discover_clip_url, discover_background_url, discover_clip_start_seconds, discover_clip_end_seconds, discover_enabled, status, audio_url',
      )
      .in('id', songIds);

    if (songsRes.error) {
      throw new Error(
        `Failed to load skipped discover songs: ${songsRes.error.message}`,
      );
    }

    const songs = (songsRes.data || []).map((song: any) => ({
      ...song,
      discover_clip_url: song.discover_clip_url ?? song.audio_url ?? null,
      discover_background_url:
        song.discover_background_url ?? song.artwork_url ?? null,
    }));

    const artistIds = [
      ...new Set(songs.map((s: any) => s.artist_id as string).filter(Boolean)),
    ];
    const artistsRes =
      artistIds.length > 0
        ? await supabase
            .from('users')
            .select('id, display_name, avatar_url, headline')
            .in('id', artistIds)
        : ({ data: [] as any[], error: null } as any);

    const artistById = new Map(
      (artistsRes.data || []).map((u: any) => [u.id, u]),
    );
    const songById = new Map(songs.map((s: any) => [s.id, s]));
    const likeCountBySongId = new Map<string, number>();
    const likedSongIds = new Set<string>();

    const ordered = await this.signDiscoverClipUrls(
      songIds
        .map((songId) => songById.get(songId))
        .filter(Boolean)
        .map((song: any) => ({
          ...this.toDiscoverCard(
            song,
            artistById.get(song.artist_id),
            likeCountBySongId,
            likedSongIds,
          ),
          likedAt: swipedAtBySongId.get(song.id) ?? new Date().toISOString(),
          direction: 'left_skip' as const,
        })),
    );

    return { items: ordered, total: total ?? ordered.length };
  }

  async getSongLikes(
    songId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<{ songId: string; totalLikes: number; likes: SongLikeUser[] }> {
    const supabase = getSupabaseClient();
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
    const offset = Math.max(options?.offset ?? 0, 0);

    const { count, error: countError } = await supabase
      .from('likes')
      .select('*', { count: 'exact', head: true })
      .eq('song_id', songId);
    if (countError) {
      throw new Error(`Failed to count song likes: ${countError.message}`);
    }

    const { data: likeRows, error: likesError } = await supabase
      .from('likes')
      .select('user_id, created_at')
      .eq('song_id', songId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (likesError) {
      throw new Error(`Failed to load song likes: ${likesError.message}`);
    }

    const rows = (likeRows ?? []) as Array<{
      user_id: string;
      created_at: string | null;
    }>;
    const userIds = [
      ...new Set(rows.map((row) => row.user_id).filter(Boolean)),
    ];
    const usersById = new Map<
      string,
      { displayName: string | null; avatarUrl: string | null }
    >();

    if (userIds.length > 0) {
      const { data: userRows, error: usersError } = await supabase
        .from('users')
        .select('id, display_name, avatar_url')
        .in('id', userIds);
      if (usersError) {
        throw new Error(`Failed to load like users: ${usersError.message}`);
      }
      for (const user of (userRows ?? []) as Array<{
        id: string;
        display_name: string | null;
        avatar_url: string | null;
      }>) {
        usersById.set(user.id, {
          displayName: user.display_name ?? null,
          avatarUrl: user.avatar_url ?? null,
        });
      }
    }

    return {
      songId,
      totalLikes: count ?? 0,
      likes: rows.map((row) => {
        const user = usersById.get(row.user_id);
        return {
          userId: row.user_id,
          displayName: user?.displayName ?? null,
          avatarUrl: user?.avatarUrl ?? null,
          likedAt: row.created_at ?? new Date().toISOString(),
        };
      }),
    };
  }

  async likeSong(userId: string, songId: string) {
    const supabase = getSupabaseClient();

    // Check if already liked
    const { data: existingLike, error: existingLikeError } = await supabase
      .from('likes')
      .select('id')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .maybeSingle();

    if (existingLikeError) {
      throw new Error(
        `Failed to check like status: ${existingLikeError.message}`,
      );
    }

    if (existingLike) {
      // Already liked, return current status
      return { liked: true };
    }

    // Like
    const { error: insertError } = await supabase.from('likes').insert({
      user_id: userId,
      song_id: songId,
    });
    if (insertError) {
      if (insertError.code === '23505') {
        return { liked: true };
      }
      throw new Error(`Failed to save song to library: ${insertError.message}`);
    }
    await this.maybeNotifyArtistLike(userId, songId);
    return { liked: true };
  }

  async unlikeSong(userId: string, songId: string) {
    const supabase = getSupabaseClient();

    // Delete like if it exists
    const { error } = await supabase
      .from('likes')
      .delete()
      .eq('user_id', userId)
      .eq('song_id', songId);
    if (error) {
      throw new Error(`Failed to remove saved song: ${error.message}`);
    }

    return { liked: false };
  }

  async isLiked(userId: string, songId: string) {
    const supabase = getSupabaseClient();

    const { data: existingLike } = await supabase
      .from('likes')
      .select('id')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .single();

    return { liked: !!existingLike };
  }

  /**
   * Star a song for radio alerts. Separate from 🔥 likes.
   * Does not notify the artist and does not write to `likes`.
   */
  async favoriteSong(userId: string, songId: string) {
    const supabase = getSupabaseClient();
    const { data: existing, error: existingError } = await supabase
      .from('song_favorites')
      .select('user_id')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .maybeSingle();
    if (existingError) {
      throw new Error(
        `Failed to check favorite status: ${existingError.message}`,
      );
    }
    if (existing) return { favorited: true };

    const { error: insertError } = await supabase.from('song_favorites').insert({
      user_id: userId,
      song_id: songId,
    });
    if (insertError) {
      if (insertError.code === '23505') return { favorited: true };
      throw new Error(`Failed to favorite song: ${insertError.message}`);
    }
    // Intentionally no artist / fanout notification — starring only opts the
    // listener into radio up-next / on-air alerts for this song.
    return { favorited: true };
  }

  async unfavoriteSong(userId: string, songId: string) {
    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from('song_favorites')
      .delete()
      .eq('user_id', userId)
      .eq('song_id', songId);
    if (error) {
      throw new Error(`Failed to remove favorite: ${error.message}`);
    }
    return { favorited: false };
  }

  async isFavorited(userId: string, songId: string) {
    const supabase = getSupabaseClient();
    const { data } = await supabase
      .from('song_favorites')
      .select('user_id')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .maybeSingle();
    return { favorited: !!data };
  }

  /**
   * Listener 1–10 score for a song. Separate from 🔥 / 💩 temperature votes.
   */
  async rateSong(userId: string, songId: string, rating: number) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) {
      throw new BadRequestException('Rating must be an integer from 1 to 10.');
    }
    const supabase = getSupabaseClient();
    const { data: song, error: songError } = await supabase
      .from('songs')
      .select('id')
      .eq('id', songId)
      .maybeSingle();
    if (songError) {
      throw new BadRequestException(`Could not verify song: ${songError.message}`);
    }
    if (!song) throw new NotFoundException('Song not found');

    let stamp = {
      voter_cohort: 'popular' as 'popular' | 'peer' | null,
      counts_toward_score: true,
    };
    try {
      stamp = await stampVote(supabase, userId, songId);
    } catch {
      // A stamp failure still saves the rating so the listener isn't stuck.
    }
    let { error } = await supabase.from('song_listener_ratings').upsert(
      {
        user_id: userId,
        song_id: songId,
        rating,
        updated_at: new Date().toISOString(),
        voter_cohort: stamp.voter_cohort,
        counts_toward_score: stamp.counts_toward_score,
      },
      { onConflict: 'user_id,song_id' },
    );
    const cohortMissing =
      !!error &&
      `${error.message ?? ''}`.toLowerCase().includes('voter_cohort');
    if (cohortMissing) {
      const retry = await supabase.from('song_listener_ratings').upsert(
        {
          user_id: userId,
          song_id: songId,
          rating,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,song_id' },
      );
      error = retry.error;
    }
    if (error) {
      throw new BadRequestException(`Could not save rating: ${error.message}`);
    }
    await supabase.rpc('refresh_song_temperature', { p_song_id: songId });
    markVotesChanged(songId);
    return { rating };
  }

  async getSongRating(userId: string, songId: string) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('song_listener_ratings')
      .select('rating')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .maybeSingle();
    if (error) {
      throw new BadRequestException(`Could not load rating: ${error.message}`);
    }
    const rating =
      data && Number.isFinite(Number((data as { rating?: number }).rating))
        ? Math.round(Number((data as { rating?: number }).rating))
        : null;
    return { rating: rating != null && rating >= 1 && rating <= 10 ? rating : null };
  }

  /** Like and favorite status for many songs in one round trip. */
  async getSavedStatus(userId: string, songIds: string[]) {
    const ids = [...new Set(songIds.filter(Boolean))].slice(0, 300);
    if (ids.length === 0) return { liked: [], favorited: [] };
    const supabase = getSupabaseClient();
    const [likes, favorites] = await Promise.all([
      supabase
        .from('likes')
        .select('song_id')
        .eq('user_id', userId)
        .in('song_id', ids),
      supabase
        .from('song_favorites')
        .select('song_id')
        .eq('user_id', userId)
        .in('song_id', ids),
    ]);
    const pick = (rows: unknown) =>
      ((rows ?? []) as Array<{ song_id: string | null }>)
        .map((row) => row.song_id)
        .filter((id): id is string => !!id);
    return { liked: pick(likes.data), favorited: pick(favorites.data) };
  }

  /** 🔥 liked songs (library). */
  async getLibrarySongs(userId: string) {
    return this.getUserSavedSongs(userId, 'likes');
  }

  /** ⭐ starred songs (radio alert list). Starts empty — not seeded from likes. */
  async getFavoriteSongs(userId: string) {
    return this.getUserSavedSongs(userId, 'song_favorites');
  }

  private async getUserSavedSongs(
    userId: string,
    table: 'likes' | 'song_favorites',
  ) {
    const supabase = getSupabaseClient();
    const label = table === 'likes' ? 'library' : 'favorites';

    const { data: likesRows, error: likesError } = await supabase
      .from(table)
      .select('song_id, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(500);

    if (likesError) {
      throw new Error(`Failed to load ${label} songs: ${likesError.message}`);
    }

    type SongRow = {
      id: string;
      title: string;
      artist_name: string;
      artist_id: string;
      artwork_url: string | null;
      audio_url: string | null;
      sample_url: string | null;
      duration_seconds: number | null;
      like_count: number | null;
      play_count: number | null;
      status: string | null;
      price_cents: number | null;
      is_for_sale: boolean | null;
      discover_enabled: boolean | null;
      discover_clip_url: string | null;
      discover_clip_start_seconds: number | null;
      discover_clip_end_seconds: number | null;
    };

    const rows = (likesRows ?? []) as Array<{
      song_id: string;
      created_at: string | null;
    }>;

    const likedAtBySongId = new Map<string, string>();
    for (const row of rows) {
      if (!likedAtBySongId.has(row.song_id)) {
        likedAtBySongId.set(
          row.song_id,
          row.created_at ?? new Date().toISOString(),
        );
      }
    }
    const orderedSongIds = rows.map((r) => r.song_id);
    const uniqueSongIds = [...new Set(orderedSongIds)];

    const songsById = new Map<string, SongRow>();
    const adminFallbackById = new Map<
      string,
      {
        id: string;
        title: string;
        artist_name: string | null;
        artwork_url: string | null;
        audio_url: string | null;
        duration_seconds: number | null;
      }
    >();
    if (uniqueSongIds.length > 0) {
      const { data: songRows, error: songsError } = await supabase
        .from('songs')
        .select(
          'id, title, artist_name, artist_id, artwork_url, audio_url, sample_url, duration_seconds, like_count, play_count, status, price_cents, is_for_sale, discover_enabled, discover_clip_url, discover_clip_start_seconds, discover_clip_end_seconds',
        )
        .in('id', uniqueSongIds);
      if (songsError) {
        throw new Error(`Failed to load ${label} songs: ${songsError.message}`);
      }
      for (const song of (songRows ?? []) as SongRow[]) {
        songsById.set(song.id, song);
      }

      const { data: adminFallbackRows, error: adminFallbackError } =
        await supabase
          .from('admin_fallback_songs')
          .select(
            'id, title, artist_name, artwork_url, audio_url, duration_seconds',
          )
          .in('id', uniqueSongIds);
      if (adminFallbackError) {
        throw new Error(
          `Failed to load fallback ${label} songs: ${adminFallbackError.message}`,
        );
      }
      for (const row of (adminFallbackRows ?? []) as Array<{
        id: string;
        title: string;
        artist_name: string | null;
        artwork_url: string | null;
        audio_url: string | null;
        duration_seconds: number | null;
      }>) {
        adminFallbackById.set(row.id, row);
      }
    }

    // Which of these songs has the listener already purchased (full ownership)?
    const ownedSongIds = new Set<string>();
    if (uniqueSongIds.length > 0) {
      const { data: purchaseRows, error: purchaseError } = await supabase
        .from('song_purchases')
        .select('song_id')
        .eq('user_id', userId)
        .eq('status', 'completed')
        .in('song_id', uniqueSongIds);
      if (purchaseError && !this.isMissingTableError(purchaseError, 'song_purchases')) {
        throw new Error(
          `Failed to load library purchases: ${purchaseError.message}`,
        );
      }
      for (const row of (purchaseRows ?? []) as Array<{ song_id: string }>) {
        ownedSongIds.add(row.song_id);
      }
    }

    const librarySongs = (
      await Promise.all(
        rows.map(async (r) => {
          try {
            const song = songsById.get(r.song_id) ?? null;
            const fallback = adminFallbackById.get(r.song_id) ?? null;
            if (song && song.status !== 'approved') return null;
            if (!song && !fallback) return null;
            // Liked = 30-second sample only. Real songs play their signed sample
            // (null until rendered, so the full track never leaks); admin
            // fallback/radio content has no sample, so sign its full audio.
            const audioUrl = song
              ? (await signSongAudioUrl(song.sample_url ?? null)) ?? null
              : (await signSongAudioUrl(fallback!.audio_url)) ??
                fallback!.audio_url;
            // Discover clip (signed) is available only for real songs that have
            // discover enabled with a rendered clip.
            const discoverEnabled = !!song?.discover_enabled;
            const discoverClipUrl =
              song && discoverEnabled
                ? (await signSongAudioUrl(song.discover_clip_url ?? null)) ??
                  null
                : null;
            const id = song?.id ?? fallback!.id;
            return {
              id,
              title: song?.title ?? fallback!.title,
              artistName:
                song?.artist_name ?? fallback?.artist_name ?? 'Unknown artist',
              artistId: song?.artist_id ?? '',
              artworkUrl: song?.artwork_url ?? fallback?.artwork_url ?? null,
              audioUrl,
              // Explicit sample url (same signed 30s sample as audioUrl for real
              // songs; admin/radio fallback has no sample).
              sampleUrl: song ? audioUrl : null,
              durationSeconds:
                song?.duration_seconds ?? fallback?.duration_seconds ?? 180,
              likeCount: song?.like_count ?? 0,
              playCount: song?.play_count ?? 0,
              // Sales + ownership so the library can offer Buy / full playback.
              priceCents: song?.price_cents ?? 99,
              forSale: song ? song.is_for_sale !== false : false,
              owned: ownedSongIds.has(id),
              // Discover clip for in-library preview.
              discoverEnabled,
              discoverClipUrl,
              discoverClipStartSeconds: song?.discover_clip_start_seconds ?? null,
              discoverClipEndSeconds: song?.discover_clip_end_seconds ?? null,
              likedAt:
                likedAtBySongId.get(id) ?? new Date().toISOString(),
            };
          } catch {
            return null;
          }
        }),
      )
    ).filter((song): song is NonNullable<typeof song> => song !== null);

    const songIds = [...new Set(librarySongs.map((s) => s.id))];
    const likeCountsBySongId = new Map<string, number>();
    const fireVotesBySongId = new Map<string, number>();
    const shitVotesBySongId = new Map<string, number>();
    const temperatureBySongId = new Map<string, number>();
    let listensBySongId = new Map<string, number>();

    if (songIds.length > 0) {
      listensBySongId = await this.getListenCountBySongId(songIds);
      if (listensBySongId.size === 0) {
        listensBySongId = await this.getEarsReachedBySongId(songIds);
      }

      const { data: likeRows, error: likesCountError } = await supabase
        .from('likes')
        .select('song_id')
        .in('song_id', songIds);
      if (!likesCountError) {
        for (const row of (likeRows ?? []) as Array<{ song_id: string }>) {
          likeCountsBySongId.set(
            row.song_id,
            (likeCountsBySongId.get(row.song_id) ?? 0) + 1,
          );
        }
      }

      const { data: temperatureRows, error: temperatureError } = await supabase
        .from('song_temperature')
        .select('song_id, fire_votes, shit_votes, temperature_percent')
        .in('song_id', songIds);
      const missingSongTemperatureTable =
        temperatureError &&
        (temperatureError.code === '42P01' ||
          temperatureError.code === 'PGRST205');
      if (!temperatureError && temperatureRows) {
        for (const row of temperatureRows as Array<{
          song_id: string;
          fire_votes: number | null;
          shit_votes: number | null;
          temperature_percent: number | null;
        }>) {
          fireVotesBySongId.set(row.song_id, Number(row.fire_votes ?? 0) || 0);
          shitVotesBySongId.set(row.song_id, Number(row.shit_votes ?? 0) || 0);
          temperatureBySongId.set(
            row.song_id,
            Number.isFinite(row.temperature_percent as number)
              ? Math.max(
                  0,
                  Math.min(100, Math.round(Number(row.temperature_percent))),
                )
              : 50,
          );
        }
      } else if (temperatureError && !missingSongTemperatureTable) {
        // Non-fatal: library still loads without temperature aggregates.
      } else {
        const { data: reactionsRows, error: reactionsError } = await supabase
          .from('leaderboard_likes')
          .select('song_id, reaction')
          .in('song_id', songIds);
        if (!reactionsError) {
          for (const row of (reactionsRows ?? []) as Array<{
            song_id: string;
            reaction: string | null;
          }>) {
            if (row.reaction === 'shit') {
              shitVotesBySongId.set(
                row.song_id,
                (shitVotesBySongId.get(row.song_id) ?? 0) + 1,
              );
            } else {
              fireVotesBySongId.set(
                row.song_id,
                (fireVotesBySongId.get(row.song_id) ?? 0) + 1,
              );
            }
          }
        }
      }
    }

    return librarySongs.map((song) => {
      const fireVotes = fireVotesBySongId.get(song.id) ?? 0;
      const shitVotes = shitVotesBySongId.get(song.id) ?? 0;
      const totalVotes = fireVotes + shitVotes;
      return {
        ...song,
        listenCount: listensBySongId.get(song.id) ?? 0,
        likeCount: likeCountsBySongId.get(song.id) ?? song.likeCount,
        fireVotes,
        shitVotes,
        temperaturePercent:
          temperatureBySongId.get(song.id) ??
          Math.max(0, Math.min(100, 50 + fireVotes - shitVotes)),
      };
    });
  }

  async toggleLike(userId: string, songId: string) {
    const supabase = getSupabaseClient();

    // Check if already liked
    const { data: existingLike, error: existingLikeError } = await supabase
      .from('likes')
      .select('id')
      .eq('user_id', userId)
      .eq('song_id', songId)
      .maybeSingle();

    if (existingLikeError) {
      throw new Error(
        `Failed to check like status: ${existingLikeError.message}`,
      );
    }

    if (existingLike) {
      // Unlike
      const { error: unlikeError } = await supabase
        .from('likes')
        .delete()
        .eq('id', existingLike.id);
      if (unlikeError) {
        throw new Error(`Failed to remove saved song: ${unlikeError.message}`);
      }
      return { liked: false };
    } else {
      if (
        await isActionFlood(supabase, {
          table: 'likes',
          userId,
          limit: 20,
          reason: 'like_flood',
          detail: 'Saved songs faster than a person usually can',
        })
      ) {
        throw new BadRequestException(
          'Please slow down before liking more songs.',
        );
      }
      // Like
      const { error: likeError } = await supabase.from('likes').insert({
        user_id: userId,
        song_id: songId,
      });
      if (likeError) {
        if (likeError.code === '23505') {
          return { liked: true };
        }
        throw new Error(`Failed to save song to library: ${likeError.message}`);
      }
      await this.maybeNotifyArtistLike(userId, songId);
      return { liked: true };
    }
  }

  async recordProfileListen(
    songId: string,
    userId: string | null,
  ): Promise<{ recorded: true }> {
    const supabase = getSupabaseClient();

    const { data: song, error: songErr } = await supabase
      .from('songs')
      .select('id, artist_id, status')
      .eq('id', songId)
      .single();

    if (songErr || !song) {
      throw new NotFoundException('Song not found');
    }
    if ((song as any).status !== 'approved') {
      throw new ForbiddenException('Song is not available');
    }

    const { error } = await supabase.from('song_profile_listens').insert({
      song_id: songId,
      artist_id: (song as any).artist_id,
      user_id: userId,
    });
    if (error) {
      throw new Error(`Failed to record profile listen: ${error.message}`);
    }
    return { recorded: true };
  }
}
