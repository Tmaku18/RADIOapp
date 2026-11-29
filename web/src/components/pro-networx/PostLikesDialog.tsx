'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { discoveryApi } from '@/lib/api';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';

type PostLikeUser = {
  userId: string;
  displayName: string | null;
  avatarUrl: string | null;
  likedAt: string | null;
};

function formatLikedAt(iso: string | null): string {
  if (!iso) return 'Recently';
  const likedAt = new Date(iso);
  if (!Number.isFinite(likedAt.getTime())) return 'Recently';
  const diffMs = Date.now() - likedAt.getTime();
  const mins = Math.floor(diffMs / 60000);
  const hrs = Math.floor(diffMs / 3600000);
  const days = Math.floor(diffMs / 86400000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  if (hrs < 24) return `${hrs}h ago`;
  if (days < 7) return `${days}d ago`;
  return likedAt.toLocaleDateString();
}

export function PostLikesDialog({
  open,
  onOpenChange,
  postId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  postId: string | null;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalLikes, setTotalLikes] = useState(0);
  const [likes, setLikes] = useState<PostLikeUser[]>([]);

  useEffect(() => {
    if (!open || !postId) return;
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await discoveryApi.listPostLikes(postId);
        if (cancelled) return;
        setTotalLikes(res.data?.totalLikes ?? 0);
        setLikes(Array.isArray(res.data?.likes) ? res.data.likes : []);
      } catch {
        if (cancelled) return;
        setError('Could not load likes right now.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [open, postId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Likes ({totalLikes})</DialogTitle>
        </DialogHeader>
        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>
        ) : error ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{error}</p>
        ) : likes.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No likes yet.</p>
        ) : (
          <ul className="max-h-[60vh] space-y-1 overflow-y-auto">
            {likes.map((like) => {
              const name = like.displayName?.trim() || 'Someone';
              return (
                <li key={like.userId}>
                  <Link
                    href={`/pro-networx/u/${encodeURIComponent(like.userId)}`}
                    className="flex items-center gap-3 rounded-md px-1 py-2 hover:bg-muted"
                    onClick={() => onOpenChange(false)}
                  >
                    <Avatar className="h-9 w-9">
                      {like.avatarUrl ? <AvatarImage src={like.avatarUrl} alt="" /> : null}
                      <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
                    </Avatar>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatLikedAt(like.likedAt)}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
