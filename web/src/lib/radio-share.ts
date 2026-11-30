import { getStationById } from '@/data/station-map';
import { shareMessage } from '@/lib/share-brief';

const SITE_ORIGIN = 'https://www.networxradio.com';

function origin(): string {
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return SITE_ORIGIN;
}

export function stationDisplayName(stationId: string | null | undefined): string {
  const id = stationId?.trim();
  if (!id) return 'NetworX Radio';
  return getStationById(id)?.genre || 'NetworX Radio';
}

export function stationShareUrl(stationId: string): string {
  return `${origin()}/radio/${encodeURIComponent(stationId)}`;
}

export function artistShareUrl(artistId: string, songId?: string | null): string {
  // Use /open/artists so SMS/iMessage open the browser reliably, then hand off
  // to the installed app. Direct /artists/* Universal Links can fail with
  // "Unable to Open Page" when association isn't verified on the device.
  const base = `${origin()}/open/artists/${encodeURIComponent(artistId)}`;
  const song = songId?.trim();
  if (!song) return base;
  return `${base}?song=${encodeURIComponent(song)}`;
}

export function stationShareLead(stationId: string): string {
  const name = stationDisplayName(stationId);
  return `Listen to ${name} on NETWORX Radio.`;
}

export function stationShareText(stationId: string): string {
  return shareMessage(stationShareLead(stationId), stationShareUrl(stationId));
}

export function artistShareLead(input: {
  artistName: string;
  songTitle?: string | null;
}): string {
  const name = input.artistName.trim() || 'This artist';
  const title = input.songTitle?.trim();
  return title
    ? `${name} is on NETWORX Radio right now with "${title}".`
    : `${name} is on NETWORX Radio.`;
}

export function artistShareText(input: {
  artistName: string;
  artistId: string;
  songTitle?: string | null;
  songId?: string | null;
}): string {
  return shareMessage(
    artistShareLead(input),
    artistShareUrl(input.artistId, input.songId),
  );
}

export function proProfileShareUrl(userId: string): string {
  return `${origin()}/pro-networx/u/${encodeURIComponent(userId)}`;
}

export function proProfileShareText(input: { name: string; userId: string }): string {
  const name = input.name.trim() || 'This Pro';
  return shareMessage(
    `${name} is on Pro-Networx.`,
    proProfileShareUrl(input.userId),
  );
}

export async function shareLink(text: string, url: string): Promise<'shared' | 'copied' | 'cancelled' | 'failed'> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'NETWORX Radio', text, url });
      return 'shared';
    } catch (error) {
      if ((error as DOMException)?.name === 'AbortError') return 'cancelled';
    }
  }

  const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isPhone) {
    window.location.href = `sms:?&body=${encodeURIComponent(text)}`;
    return 'shared';
  }

  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/** Opens Instagram with the caption copied. Instagram will not attach the audio file. */
export async function shareToInstagram(text: string): Promise<'opened' | 'copied' | 'failed'> {
  let copied = false;
  try {
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    copied = false;
  }

  const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isPhone) {
    window.location.href = 'instagram://story-camera';
    return copied ? 'opened' : 'failed';
  }

  window.open('https://www.instagram.com/', '_blank', 'noopener,noreferrer');
  return copied ? 'copied' : 'failed';
}
