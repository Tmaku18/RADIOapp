'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { discoveryApi, type DiscoverFeedPost } from '@/lib/api';
import { FeedPostCard } from '@/components/pro-networx/FeedPostCard';

export function SocialPostView({
  postId,
  openLikes,
}: {
  postId: string;
  openLikes: boolean;
}) {
  const [post, setPost] = useState<DiscoverFeedPost | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const res = await discoveryApi.getFeedPost(postId);
        if (cancelled) return;
        setPost(res.data ?? null);
        setMissing(!res.data);
      } catch {
        if (!cancelled) setMissing(true);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [postId]);

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-6">
      <Link href="/social" className="text-sm text-muted-foreground hover:underline">
        Back to feed
      </Link>
      <div className="mt-4">
        {!post && !missing ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Loading…</p>
        ) : missing || !post ? (
          <p className="py-16 text-center text-sm text-muted-foreground">Post not found.</p>
        ) : (
          <FeedPostCard post={post} openLikes={openLikes} onChange={setPost} />
        )}
      </div>
    </div>
  );
}
