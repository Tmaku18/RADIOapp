'use client';

import { FormEvent, useEffect, useId, useState } from 'react';
import { ANDROID_APP_URL, IOS_APP_URL, iosInstallLabel } from '@/lib/app-install';
import { newsSignupsApi } from '@/lib/api';

export const BETA_OPEN_EVENT = 'networx-beta-open';

export function openBetaDownload() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(BETA_OPEN_EVENT));
}

export function BetaDownloadPopup() {
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [wantsNews, setWantsNews] = useState(false);
  const [email, setEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('beta') === '1') setOpen(true);

    const onOpen = () => setOpen(true);
    window.addEventListener(BETA_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(BETA_OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  const appleLabel = iosInstallLabel(IOS_APP_URL);
  const appleIsBeta = /testflight/i.test(IOS_APP_URL);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const next = email.trim();
    if (!next) {
      setError('Enter an email, or leave this unchecked.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await newsSignupsApi.create(next);
      setSaved(true);
    } catch {
      setError('That email could not be saved. Check it and try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/70"
        onClick={() => setOpen(false)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-md rounded-2xl border border-cyan-400/40 bg-black/90 p-6 text-white shadow-[0_0_40px_rgba(34,211,238,0.18)]"
      >
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full text-2xl leading-none text-white hover:bg-white/10"
          aria-label="Close download popup"
        >
          ×
        </button>
        <p className="font-dim-mono text-[10px] tracking-[0.3em] text-cyan-300 uppercase">
          NETWORX Radio
        </p>
        <h2 id={titleId} className="mt-2 font-outfit text-2xl font-semibold">
          Download the beta now
        </h2>
        <p className="mt-2 text-sm text-white/70">
          Hear artist-authorized radio, share a clip, and follow new music. Pick the phone you use.
        </p>

        <div className="mt-5 grid gap-3">
          <a
            href={IOS_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center rounded-full bg-cyan-400 px-4 py-3 text-center text-sm font-semibold text-black hover:bg-white"
          >
            {appleIsBeta ? 'Apple beta' : 'Download for iPhone'}
            <span className="sr-only">. {appleLabel}</span>
          </a>
          <a
            href={ANDROID_APP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center rounded-full border border-cyan-400 px-4 py-3 text-center text-sm font-semibold text-cyan-200 hover:bg-cyan-400 hover:text-black"
          >
            Android beta
          </a>
          <p className="text-center text-xs text-white/50">
            {appleIsBeta ? 'iPhone opens the TestFlight beta. ' : 'iPhone opens the App Store. '}
            Android opens Google Play.
          </p>
        </div>

        <div className="mt-5 border-t border-white/10 pt-4">
          {saved ? (
            <p className="text-sm font-medium text-cyan-200">
              Thank you. You are signed up for news.
            </p>
          ) : (
            <>
              <label className="flex items-start gap-3 text-sm text-white/80">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-cyan-400"
                  checked={wantsNews}
                  onChange={(event) => {
                    setWantsNews(event.target.checked);
                    setError('');
                  }}
                />
                <span>Sign up for news. Optional. We will keep this email for later.</span>
              </label>

              {wantsNews && (
                <form onSubmit={onSubmit} className="mt-3 grid gap-2">
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="Email"
                    className="w-full rounded-lg border border-white/20 bg-black px-3 py-2 text-sm text-white outline-none focus:border-cyan-300"
                  />
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center justify-center rounded-full bg-cyan-400 px-4 py-3 text-sm font-semibold text-black hover:bg-white disabled:opacity-60"
                  >
                    {saving ? 'Saving…' : 'Sign up'}
                  </button>
                </form>
              )}
              {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
