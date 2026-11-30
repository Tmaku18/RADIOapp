import { clampFullSongWindow } from './soundtrack-window';

describe('clampFullSongWindow', () => {
  it('keeps a short selection inside the song', () => {
    expect(clampFullSongWindow(12, 27, 180)).toEqual({ start: 12, end: 27 });
  });

  it('caps a selection at 60 seconds', () => {
    expect(clampFullSongWindow(10, 200, 240)).toEqual({ start: 10, end: 70 });
  });

  it('does not start past the end of the song', () => {
    const window = clampFullSongWindow(500, 520, 90);
    expect(window.start).toBeLessThan(90);
    expect(window.end).toBeLessThanOrEqual(90);
    expect(window.end).toBeGreaterThan(window.start);
  });
});
