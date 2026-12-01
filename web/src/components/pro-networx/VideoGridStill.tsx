import Image from 'next/image';
import type { DiscoverFeedPost } from '@/lib/api';

function remote(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** Portfolio tile: a poster when the video has one, otherwise the clip itself. */
export function VideoGridStill({ post }: { post: DiscoverFeedPost }) {
  if (post.mediaType !== 'video') {
    return (
      <Image
        src={post.imageUrl}
        alt={post.caption || 'Post'}
        fill
        sizes="(max-width: 640px) 33vw, 200px"
        className="object-cover"
        unoptimized={remote(post.imageUrl)}
      />
    );
  }
  const poster = post.thumbnailUrl?.trim() ?? '';
  return (
    <>
      {poster ? (
        <Image
          src={poster}
          alt={post.caption || 'Video'}
          fill
          sizes="(max-width: 640px) 33vw, 200px"
          className="object-cover"
          unoptimized={remote(poster)}
        />
      ) : (
        <video
          src={post.imageUrl}
          muted
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <span className="pointer-events-none absolute bottom-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-[11px] leading-none text-white">
        ▶
      </span>
    </>
  );
}
