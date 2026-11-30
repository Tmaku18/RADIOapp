'use client';

import Link from 'next/link';
import { Music2 } from 'lucide-react';
import type { DiscoverFeedPost } from '@/lib/api';

export function SoundtrackCredit({
  post,
  light = false,
}: {
  post: DiscoverFeedPost;
  light?: boolean;
}) {
  const title = post.soundtrackTitle?.trim();
  const artist = post.soundtrackArtistName?.trim();
  if (!title || !post.soundtrackAudioUrl) return null;
  const label = artist ? `${artist} — ${title}` : title;
  const className = light
    ? 'inline-flex max-w-full items-center gap-1 rounded-full bg-black/45 px-2.5 py-1 text-xs font-semibold text-white'
    : 'inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-foreground';
  const inner = (
    <>
      <Music2 className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{label}</span>
    </>
  );
  if (!post.soundtrackArtistId) return <span className={className}>{inner}</span>;
  return (
    <Link href={`/artist/${post.soundtrackArtistId}`} className={className}>
      {inner}
    </Link>
  );
}
