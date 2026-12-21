'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { refineryApi } from '@/lib/api';
import type {
  RefineryReviewFormPayload,
  RefinerySubmitReviewPayload,
} from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ArtworkImage } from '@/components/common/ArtworkImage';
import { usePlaybackOptional } from '@/components/playback/PlaybackProvider';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  REFINERY_MIN_COMMENT_CHARS,
  REFINERY_RATING_QUESTIONS,
  REFINERY_REVIEW_REWARD_CENTS,
  REFINERY_SURVEY_QUESTIONS,
  RatingKey,
} from '@/data/refinery-questions';

type Ratings = Record<RatingKey, number>;
type SurveyAnswers = Record<string, string>;
type CustomAnswers = Record<string, string>;

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function RefineryTrackPlayer({
  src,
  playRequest,
  onFinished,
}: {
  src: string;
  playRequest: number;
  onFinished: () => void;
}) {
  const playback = usePlaybackOptional();
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const heldRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const heardRef = useRef(0);
  const finishedRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const release = useCallback(() => {
    if (!heldRef.current) return;
    heldRef.current = false;
    playbackRef.current?.actions.releaseExternalMedia();
  }, []);

  const hold = useCallback(() => {
    if (heldRef.current) return;
    heldRef.current = true;
    playbackRef.current?.actions.holdForExternalMedia();
  }, []);

  useEffect(() => release, [release]);

  const markFinishedIfEarned = useCallback(() => {
    const length = audioRef.current?.duration ?? 0;
    if (!Number.isFinite(length) || length <= 0 || finishedRef.current) return;
    if (heardRef.current < length - 1.5) return;
    finishedRef.current = true;
    onFinished();
  }, [onFinished]);

  useEffect(() => {
    if (playRequest === 0) return;
    const el = audioRef.current;
    if (!el) return;
    void el.play().catch(() => setPlaying(false));
  }, [playRequest]);

  const onTime = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.currentTime > heardRef.current + 1.25) {
      el.currentTime = heardRef.current;
    } else if (el.currentTime > heardRef.current) {
      heardRef.current = el.currentTime;
    }
    setTime(el.currentTime);
  };

  const seek = (next: number) => {
    const el = audioRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(next, heardRef.current));
    el.currentTime = clamped;
    setTime(clamped);
  };

  return (
    <div className="space-y-2">
      <audio
        ref={audioRef}
        src={src}
        preload="auto"
        onPlay={() => {
          hold();
          setPlaying(true);
        }}
        onPause={() => {
          release();
          setPlaying(false);
        }}
        onEnded={() => {
          release();
          setPlaying(false);
          const el = audioRef.current;
          const length = el?.duration ?? 0;
          const earned =
            Number.isFinite(length) &&
            length > 0 &&
            heardRef.current >= length - 1.5;
          if (!earned && el) {
            el.currentTime = heardRef.current;
            setTime(heardRef.current);
            return;
          }
          if (el && Number.isFinite(length)) {
            heardRef.current = Math.max(heardRef.current, length);
            setTime(length);
          }
          markFinishedIfEarned();
        }}
        onTimeUpdate={onTime}
        onLoadedMetadata={() => {
          const el = audioRef.current;
          if (el && Number.isFinite(el.duration)) setDuration(el.duration);
        }}
      />
      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            const el = audioRef.current;
            if (!el) return;
            if (el.paused) void el.play();
            else el.pause();
          }}
        >
          {playing ? 'Pause' : 'Play'}
        </Button>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={duration > 0 ? Math.min(time, duration) : 0}
          disabled={!duration}
          onChange={(e) => seek(Number(e.target.value))}
          className="w-full"
          aria-label="Song position. Rewind is allowed. Skipping ahead is not."
        />
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{formatClock(time)}</span>
        <span>{formatClock(duration)}</span>
      </div>
    </div>
  );
}

const initialRatings: Ratings = {
  overall_rating: 5,
  beat_rating: 5,
  lyrics_rating: 5,
  chorus_rating: 5,
  opening_ending_rating: 5,
};

export default function ReviewPage() {
  const router = useRouter();
  const params = useParams<{ songId: string }>();
  const songId = params?.songId;

  const [form, setForm] = useState<RefineryReviewFormPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ratings, setRatings] = useState<Ratings>(initialRatings);
  const [survey, setSurvey] = useState<SurveyAnswers>({});
  const [customAnswers, setCustomAnswers] = useState<CustomAnswers>({});
  const [comment, setComment] = useState('');
  const [listenComplete, setListenComplete] = useState(false);
  const [playRequest, setPlayRequest] = useState(0);

  const load = useCallback(async () => {
    if (!songId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await refineryApi.getReviewForm(songId);
      setForm(res.data);
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object'
          ? ((err as { response?: { data?: { message?: unknown } } }).response
              ?.data?.message as string | undefined)
          : undefined;
      setError(msg ?? 'Failed to load review form.');
    } finally {
      setLoading(false);
    }
  }, [songId]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateRating = (key: RatingKey, value: number) => {
    setRatings((prev) => ({ ...prev, [key]: value }));
  };

  const allSurveyAnswered = REFINERY_SURVEY_QUESTIONS.every(
    (q) => typeof survey[q.key] === 'string' && survey[q.key].length > 0,
  );
  const allCustomAnswered =
    !form ||
    form.customQuestions.every(
      (q) => (customAnswers[q.id] ?? '').trim().length > 0,
    );
  const noteReady = comment.trim().length >= REFINERY_MIN_COMMENT_CHARS;

  const handleSubmit = async () => {
    if (!songId) return;
    setSubmitting(true);
    setError(null);
    try {
      const payload: RefinerySubmitReviewPayload = {
        overallRating: ratings.overall_rating,
        beatRating: ratings.beat_rating,
        lyricsRating: ratings.lyrics_rating,
        chorusRating: ratings.chorus_rating,
        openingEndingRating: ratings.opening_ending_rating,
        surveyResponses: survey,
        customResponses: customAnswers,
        comment: comment.trim(),
      };
      await refineryApi.submitReview(songId, payload);
      router.push('/refinery?reviewed=1');
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object'
          ? ((err as { response?: { data?: { message?: unknown } } }).response
              ?.data?.message as string | undefined)
          : undefined;
      setError(msg ?? 'Failed to submit review.');
      setSubmitting(false);
    }
  };

  if (loading) {
    return <p className="text-muted-foreground">Loading review form…</p>;
  }

  if (error && !form) {
    return (
      <div className="space-y-4">
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Button asChild variant="outline">
          <Link href="/refinery">Back to The Refinery</Link>
        </Button>
      </div>
    );
  }

  if (!form) return null;

  const { song, customQuestions } = form;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Review song</h1>
        <p className="text-muted-foreground mt-1">
          Listen to the full song, then complete every section. You&apos;ll
          earn ${(REFINERY_REVIEW_REWARD_CENTS / 100).toFixed(2)} when you
          submit.
        </p>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center gap-3">
            <ArtworkImage
              src={song.artworkUrl}
              alt={song.title}
              className="h-14 w-14 rounded object-cover"
            />
            <div>
              <CardTitle>{song.title}</CardTitle>
              <p className="text-sm text-muted-foreground">{song.artistName}</p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <RefineryTrackPlayer
            src={song.audioUrl}
            playRequest={playRequest}
            onFinished={() => setListenComplete(true)}
          />
          {!listenComplete && (
            <p className="text-xs text-muted-foreground">
              Ratings, survey answers, the artist&apos;s questions, and your
              note stay locked until this song plays through to the end.
              Rewinding is fine. Skipping ahead does not count.
            </p>
          )}
        </CardContent>
      </Card>

      <fieldset disabled={!listenComplete} className="space-y-6 min-w-0 border-0 p-0">
      <Card>
        <CardHeader>
          <CardTitle>Rate each aspect (1-10)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {REFINERY_RATING_QUESTIONS.map((q) => (
            <div key={q.key} className="space-y-1">
              <div className="flex items-center justify-between">
                <Label className="text-sm font-medium">{q.question}</Label>
                <span className="text-sm font-semibold w-8 text-right">
                  {ratings[q.key]}
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={10}
                step={1}
                value={ratings[q.key]}
                onChange={(e) =>
                  updateRating(q.key as RatingKey, Number(e.target.value))
                }
                className="w-full"
              />
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>1</span>
                <span>10</span>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Survey questions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {REFINERY_SURVEY_QUESTIONS.map((q) => (
            <div key={q.key} className="space-y-2">
              <Label className="text-sm font-medium">{q.question}</Label>
              <div className="flex flex-wrap gap-2">
                {q.options.map((opt) => {
                  const checked = survey[q.key] === opt;
                  return (
                    <button
                      key={opt}
                      type="button"
                      className={`text-sm rounded-full px-3 py-1 border transition-colors ${
                        checked
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background hover:bg-muted'
                      }`}
                      onClick={() =>
                        setSurvey((prev) => ({ ...prev, [q.key]: opt }))
                      }
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {customQuestions.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>The artist&apos;s questions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {customQuestions.map((q) => (
              <div key={q.id} className="space-y-1">
                <Label className="text-sm font-medium">{q.questionText}</Label>
                <Textarea
                  rows={2}
                  value={customAnswers[q.id] ?? ''}
                  maxLength={1000}
                  onChange={(e) =>
                    setCustomAnswers((prev) => ({
                      ...prev,
                      [q.id]: e.target.value,
                    }))
                  }
                  placeholder="Your answer (required)…"
                />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Written note</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Textarea
            rows={3}
            value={comment}
            maxLength={2000}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Write at least a sentence about what you heard."
          />
          <p className="text-xs text-muted-foreground">
            {comment.trim().length}/{REFINERY_MIN_COMMENT_CHARS} characters
            required before this review pays Yield.
          </p>
        </CardContent>
      </Card>
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button asChild variant="outline">
          <Link href="/refinery">Cancel</Link>
        </Button>
        <Button
          onClick={() => void handleSubmit()}
          disabled={
            submitting ||
            !listenComplete ||
            !allSurveyAnswered ||
            !allCustomAnswered ||
            !noteReady
          }
          size="lg"
        >
          {submitting
            ? 'Submitting…'
            : `Submit review (+$${(REFINERY_REVIEW_REWARD_CENTS / 100).toFixed(2)})`}
        </Button>
      </div>
      {(!listenComplete || !allSurveyAnswered || !allCustomAnswered || !noteReady) && (
        <p className="text-xs text-muted-foreground text-right">
          {!listenComplete
            ? 'Listen to the whole song before you can leave feedback.'
            : !noteReady
              ? `Write at least ${REFINERY_MIN_COMMENT_CHARS} characters to submit.`
              : 'Please answer every required question to submit.'}
        </p>
      )}

      <Dialog open={playRequest === 0} onOpenChange={() => {}}>
        <DialogContent
          className="sm:max-w-md"
          showCloseButton={false}
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Listen to the whole song first</DialogTitle>
            <DialogDescription>
              You have to hear this song all the way through before you can
              leave feedback. Ratings, survey answers, the artist&apos;s
              questions, and your note stay locked until the song ends. You
              can rewind. Skipping ahead does not unlock the form.
            </DialogDescription>
          </DialogHeader>
          <Button
            onClick={() => setPlayRequest((n) => n + 1)}
            disabled={!song.audioUrl}
          >
            Start listening
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
