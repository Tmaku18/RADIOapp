import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SAMPLE_WINDOW_SECONDS,
  clampSeekTime,
  finiteMediaDuration,
} from './playback-seek.ts';

describe('finiteMediaDuration', () => {
  it('keeps a real duration', () => {
    assert.equal(finiteMediaDuration(186, 200, false), 186);
  });

  it('falls back when the element reports NaN or Infinity', () => {
    assert.equal(finiteMediaDuration(Number.NaN, 30, true), SAMPLE_WINDOW_SECONDS);
    assert.equal(finiteMediaDuration(Number.POSITIVE_INFINITY, 186, false), 186);
  });

  it('caps samples at 30 seconds even if the file is longer', () => {
    assert.equal(finiteMediaDuration(45, 30, true), 30);
    assert.equal(finiteMediaDuration(12, 30, true), 12);
  });

  it('uses the fallback when the reported duration is 0', () => {
    assert.equal(finiteMediaDuration(0, 180, false), 180);
    assert.equal(finiteMediaDuration(0, 0, false), 0);
  });
});

describe('clampSeekTime', () => {
  it('clamps into the known duration', () => {
    assert.equal(clampSeekTime({ time: -4, duration: 30 }), 0);
    assert.equal(clampSeekTime({ time: 90, duration: 30 }), 30);
    assert.equal(clampSeekTime({ time: 12.5, duration: 30 }), 12.5);
  });

  it('honors a seekable range that covers the file', () => {
    assert.equal(
      clampSeekTime({
        time: 29.9,
        duration: 30,
        seekableStart: 0,
        seekableEnd: 29.5,
      }),
      29.5,
    );
  });

  it('does not pin a seek to a tiny buffered range', () => {
    assert.equal(
      clampSeekTime({
        time: 18,
        duration: 30,
        seekableStart: 0,
        seekableEnd: 2,
      }),
      18,
    );
  });

  it('treats a non-finite target as the start', () => {
    assert.equal(clampSeekTime({ time: Number.NaN, duration: 30 }), 0);
  });
});
