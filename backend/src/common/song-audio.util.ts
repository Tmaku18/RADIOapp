import { getSupabaseClient } from '../config/supabase.config';
import { presignLogicalGet, r2Enabled } from './r2-storage';

/**
 * Storage helpers for song audio. Full tracks live in the `songs` bucket and
 * must only be handed to clients as short-lived signed URLs through
 * purchase/owner/admin-gated endpoints. 30-second samples are rendered into the
 * same bucket and may also be signed for preview playback.
 */

const SONGS_BUCKET = 'songs';
const PUBLIC_MARKER = '/storage/v1/object/public/';

// Small in-process cache so repeated reads of the same object don't hammer the
// storage signing endpoint. Signed URLs are valid for an hour; we re-sign well
// before expiry.
const signedUrlCache = new Map<string, { value: string; expiresAt: number }>();
const SIGNED_URL_EXPIRY_SECONDS = 60 * 60;
/** Re-sign before this much life is left, so a cached URL cannot outlive itself. */
export const SIGNED_URL_REFRESH_MARGIN_MS = 10 * 60 * 1000;

/**
 * Parse a stored `songs`-bucket reference (full public URL or bare path) into
 * the object path inside the bucket. Returns null when the value does not point
 * at the songs bucket.
 */
export function parseSongStoragePath(value: string | null): string | null {
  if (!value || typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;

  const normalized = raw.startsWith('http://')
    ? `https://${raw.slice('http://'.length)}`
    : raw;

  if (!normalized.startsWith('https://')) {
    let path = normalized.replace(/^\/+/, '');
    if (path.startsWith(`${SONGS_BUCKET}/`)) {
      path = path.slice(`${SONGS_BUCKET}/`.length);
    }
    return path || null;
  }

  const fromSupabase = supabaseSongsPath(normalized);
  if (fromSupabase) return fromSupabase;
  return r2SongsPath(normalized);
}

function decodePath(parts: string[]): string | null {
  if (parts.length === 0) return null;
  const decoded = parts.map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const path = decoded.join('/');
  return path || null;
}

function supabaseSongsPath(normalized: string): string | null {
  const markers = [PUBLIC_MARKER, '/storage/v1/object/sign/'];
  for (const marker of markers) {
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex === -1) continue;
    const after = normalized.slice(markerIndex + marker.length).split('?')[0];
    const [bucket, ...rest] = after.split('/');
    if (bucket !== SONGS_BUCKET || rest.length === 0) return null;
    return decodePath(rest);
  }
  return null;
}

/** Object key inside the songs bucket, taken from a presigned R2 GET. */
function r2SongsPath(normalized: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (!parsed.hostname.endsWith('.r2.cloudflarestorage.com')) return null;
  const parts = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const [bucket, ...rest] = parts;
  const dedicated = (process.env.R2_BUCKET_SONGS || '').trim();
  const publicBucket = (process.env.R2_BUCKET_PUBLIC || '').trim();
  const key =
    dedicated && bucket === dedicated
      ? rest
      : publicBucket && bucket === publicBucket && rest[0] === SONGS_BUCKET
        ? rest.slice(1)
        : null;
  return key ? decodePath(key) : null;
}

/** When a presigned GET stops working. Null for URLs that are not AWS-signed. */
export function signedGetExpiresAtMs(url: string): number | null {
  try {
    const parsed = new URL(url);
    const amzDate = parsed.searchParams.get('X-Amz-Date');
    const expires = Number(parsed.searchParams.get('X-Amz-Expires'));
    if (!amzDate || !Number.isFinite(expires) || expires <= 0) return null;
    if (!/^\d{8}T\d{6}Z$/.test(amzDate)) return null;
    const iso = `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`;
    const start = Date.parse(iso);
    if (!Number.isFinite(start)) return null;
    return start + expires * 1000;
  } catch {
    return null;
  }
}

/**
 * Convert a stored songs-bucket reference into a short-lived signed URL. Falls
 * back to returning the original value when it is not a songs-bucket object
 * (e.g. an external URL) and null when signing fails.
 */
export async function signSongAudioUrl(
  value: string | null,
  options?: { download?: boolean | string; expiresInSeconds?: number },
): Promise<string | null> {
  if (!value || typeof value !== 'string') return null;
  const path = parseSongStoragePath(value);
  if (!path) {
    // Not a songs-bucket object; return the trimmed original (external URL).
    return value.trim() || null;
  }

  const wantsDownload = options?.download ?? false;
  const expiry = options?.expiresInSeconds ?? SIGNED_URL_EXPIRY_SECONDS;
  const cacheKey = `${path}|${wantsDownload ? 'dl' : 'stream'}|${expiry}`;

  if (!wantsDownload) {
    const hit = signedUrlCache.get(cacheKey);
    if (
      hit &&
      hit.expiresAt - Date.now() > SIGNED_URL_REFRESH_MARGIN_MS
    ) {
      return hit.value;
    }
  }

  try {
    if (r2Enabled('songs')) {
      const signed = presignLogicalGet('songs', path, expiry);
      if (signed) {
        if (!wantsDownload) {
          signedUrlCache.set(cacheKey, {
            value: signed,
            expiresAt: Date.now() + expiry * 1000,
          });
        }
        return signed;
      }
    }
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.storage
      .from(SONGS_BUCKET)
      .createSignedUrl(
        path,
        expiry,
        wantsDownload ? { download: wantsDownload } : undefined,
      );
    if (error || !data?.signedUrl) return null;
    if (!wantsDownload) {
      signedUrlCache.set(cacheKey, {
        value: data.signedUrl,
        expiresAt: Date.now() + expiry * 1000,
      });
    }
    return data.signedUrl;
  } catch {
    return null;
  }
}

/**
 * Compute the effective 30-second sample window for a song. Falls back to the
 * first 30 seconds when no explicit window is stored.
 */
export function resolveSampleWindow(song: {
  sample_start_seconds?: number | null;
  sample_end_seconds?: number | null;
  duration_seconds?: number | null;
}): { startSeconds: number; endSeconds: number } {
  const SAMPLE_MAX = 30;
  // Preserve half-second precision (0.5s nudges) in the served sample window.
  const roundHalf = (n: number) => Math.round(n * 2) / 2;
  const duration = Math.max(0, Number(song.duration_seconds ?? 0) || 0);
  let start = Math.max(0, roundHalf(Number(song.sample_start_seconds ?? 0) || 0));
  if (duration > 0 && start > duration) start = 0;

  const storedEnd = Number(song.sample_end_seconds ?? 0) || 0;
  let end = storedEnd > start ? storedEnd : start + SAMPLE_MAX;
  if (end - start > SAMPLE_MAX) end = start + SAMPLE_MAX;
  if (duration > 0 && end > duration) end = duration;
  if (end <= start) end = start + Math.min(SAMPLE_MAX, duration > 0 ? duration : SAMPLE_MAX);
  return { startSeconds: start, endSeconds: end };
}

export const SONG_SAMPLE_MAX_SECONDS = 30;
export const SONG_SAMPLE_MIN_SECONDS = 5;
