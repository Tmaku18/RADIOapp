'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

const BOX = 280;

/**
 * Square crop before a profile photo is uploaded.
 * Cancel leaves the current photo unchanged.
 */
export function SquareCropDialog({
  file,
  onCancel,
  onCropped,
}: {
  file: File;
  onCancel: () => void;
  onCropped: (file: File) => void;
}) {
  const [url, setUrl] = useState('');
  const [natural, setNatural] = useState({ w: 1, h: 1 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    return () => URL.revokeObjectURL(next);
  }, [file]);

  const cover = Math.max(BOX / natural.w, BOX / natural.h) * zoom;
  const displayW = natural.w * cover;
  const displayH = natural.h * cover;
  const limitX = Math.max(0, (displayW - BOX) / 2);
  const limitY = Math.max(0, (displayH - BOX) / 2);
  const x = Math.min(limitX, Math.max(-limitX, offset.x));
  const y = Math.min(limitY, Math.max(-limitY, offset.y));

  const finish = () => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1024;
      canvas.height = 1024;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        onCancel();
        return;
      }
      const left = (BOX - displayW) / 2 + x;
      const top = (BOX - displayH) / 2 + y;
      const sx = Math.max(0, -left / cover);
      const sy = Math.max(0, -top / cover);
      const side = BOX / cover;
      ctx.drawImage(image, sx, sy, side, side, 0, 0, 1024, 1024);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            onCancel();
            return;
          }
          onCropped(new File([blob], 'profile.jpg', { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.9,
      );
    };
    image.onerror = () => onCancel();
    image.src = url;
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-sm space-y-4 rounded-2xl bg-background p-4 text-foreground shadow-xl">
        <div>
          <h2 className="text-base font-semibold">Crop profile photo</h2>
          <p className="text-sm text-muted-foreground">Drag the photo. Pinch is the slider.</p>
        </div>
        <div
          className="mx-auto overflow-hidden rounded-full bg-muted touch-none"
          style={{ width: BOX, height: BOX }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, y: event.clientY, ox: x, oy: y };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start) return;
            setOffset({
              x: start.ox + (event.clientX - start.x),
              y: start.oy + (event.clientY - start.y),
            });
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
        >
          {url ? (
            // The crop frame is the picture itself.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={url}
              alt=""
              draggable={false}
              onLoad={(event) => {
                setNatural({
                  w: event.currentTarget.naturalWidth || 1,
                  h: event.currentTarget.naturalHeight || 1,
                });
              }}
              style={{
                width: displayW,
                height: displayH,
                transform: `translate(${(BOX - displayW) / 2 + x}px, ${(BOX - displayH) / 2 + y}px)`,
                maxWidth: 'none',
              }}
            />
          ) : null}
        </div>
        <label className="block space-y-1 text-sm">
          <span>Zoom</span>
          <input
            type="range"
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
            className="w-full"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" onClick={finish}>
            Use photo
          </Button>
        </div>
      </div>
    </div>
  );
}
