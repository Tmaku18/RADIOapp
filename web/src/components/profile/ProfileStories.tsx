'use client';

import { useEffect, useRef, useState } from 'react';
import { profileStoriesApi, type ProfileStory } from '@/lib/api';
import { Button } from '@/components/ui/button';

export function ProfileStories({
  userId,
  mine,
  hidePrivate = false,
}: {
  userId: string;
  mine: boolean;
  hidePrivate?: boolean;
}) {
  const [stories, setStories] = useState<ProfileStory[]>([]);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [composing, setComposing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => {
    profileStoriesApi
      .list(userId)
      .then((res) => setStories(res.data.stories ?? []))
      .catch(() => setStories([]));
  };

  useEffect(() => {
    load();
  }, [userId]);

  const visible = stories.filter((story) => !hidePrivate || story.visibility === 'public');
  const current = visible[index];

  const postFile = async (file: File) => {
    if (file.type.startsWith('video/')) {
      const duration = await readDuration(file);
      if (duration != null && duration > 60_000) {
        window.alert('Stories have to be a minute or less.');
        return;
      }
      const uploaded = await profileStoriesApi.uploadUrl({
        filename: file.name || 'story.mp4',
        contentType: file.type,
      });
      const { signedUrl, path } = uploaded.data;
      const put = await fetch(signedUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      if (!put.ok) throw new Error('Upload failed');
      await profileStoriesApi.createFromPath({
        path,
        contentType: file.type,
        visibility: 'public',
      });
    } else {
      await profileStoriesApi.createImage(file, undefined, 'public');
    }
    setComposing(false);
    load();
  };

  if (!mine && visible.length === 0) return null;

  return (
    <>
      <button
        type="button"
        aria-label={visible.length ? 'View stories' : 'Add a story'}
        onClick={() => {
          if (visible.length) {
            setIndex(0);
            setOpen(true);
          } else if (mine) {
            setComposing(true);
          }
        }}
        className={`rounded-full p-[3px] ${
          visible.length
            ? 'bg-gradient-to-tr from-amber-400 to-fuchsia-500'
            : 'bg-white/20'
        }`}
      >
        <span className="block rounded-full bg-background p-[3px] text-xs">
          {visible.length ? `${visible.length}` : mine ? '+' : ''}
        </span>
      </button>
      {mine && visible.length > 0 && (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => setComposing(true)}
        >
          Add story
        </button>
      )}
      {open && current && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black">
          <button
            type="button"
            className="absolute left-0 top-0 h-full w-1/3"
            aria-label="Previous story"
            onClick={() => setIndex((value) => Math.max(0, value - 1))}
          />
          <button
            type="button"
            className="absolute right-0 top-0 h-full w-1/3"
            aria-label="Next story"
            onClick={() => {
              if (index >= visible.length - 1) setOpen(false);
              else setIndex((value) => value + 1);
            }}
          />
          {current.mediaMime?.startsWith('video/') ? (
            <video src={current.mediaUrl} className="max-h-full max-w-full" autoPlay controls />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={current.mediaUrl} alt="" className="max-h-full max-w-full object-contain" />
          )}
          <div className="absolute left-4 right-4 top-4 flex gap-1">
            {visible.map((story, i) => (
              <span
                key={story.id}
                className={`h-1 flex-1 rounded ${i <= index ? 'bg-white' : 'bg-white/30'}`}
              />
            ))}
          </div>
          {current.caption && (
            <p className="absolute bottom-8 left-4 right-4 text-center text-white">{current.caption}</p>
          )}
          <button
            type="button"
            className="absolute right-4 top-8 text-white"
            onClick={() => setOpen(false)}
          >
            Close
          </button>
          {current.mine && (
            <button
              type="button"
              className="absolute bottom-8 right-4 text-sm text-white underline"
              onClick={async () => {
                await profileStoriesApi.remove(current.id);
                setOpen(false);
                load();
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
      {composing && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-4 sm:items-center">
          <div className="w-full max-w-sm rounded-2xl bg-background p-4">
            <p className="font-medium">New story</p>
            <p className="mb-3 text-sm text-muted-foreground">
              A photo or a clip up to a minute. It disappears after 24 hours.
            </p>
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void postFile(file).catch(() => window.alert('Could not post that story.'));
              }}
            />
            <div className="flex gap-2">
              <Button type="button" onClick={() => fileRef.current?.click()}>
                Choose
              </Button>
              <Button type="button" variant="outline" onClick={() => setComposing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      const ms = Number.isFinite(video.duration) ? video.duration * 1000 : null;
      URL.revokeObjectURL(url);
      resolve(ms);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    video.src = url;
  });
}
