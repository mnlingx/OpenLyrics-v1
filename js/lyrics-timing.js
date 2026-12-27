// Lyrics timing: LRC parsing, "which line is current", and the local playback clock.
// Pure logic with no DOM, network or Spotify knowledge, so it can be ported as is.

const TIME_TAG = /\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG = /<\d+:\d{1,2}(?:[.:]\d{1,3})?>/g;

/** Parse LRC text into [{ timeMs, text }] sorted by time. Empty text marks an instrumental gap. */
export function parseLrc(lrc) {
  // [offset:+500] means "show lyrics 500 ms sooner".
  const offsetMs = Number(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(lrc)?.[1] ?? 0);
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const tags = [...raw.matchAll(TIME_TAG)];
    if (!tags.length) continue;
    const text = raw.replace(TIME_TAG, '').replace(WORD_TAG, '').replace(/\s+/g, ' ').trim();
    for (const [, min, sec, frac = '0'] of tags) {
      const ms = Number(min) * 60000 + Number(sec) * 1000 + Number(frac.padEnd(3, '0'));
      lines.push({ timeMs: Math.max(0, ms - offsetMs), text });
    }
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/** Index of the line being sung at positionMs, or -1 before the first line. */
export function lineIndexAt(lines, positionMs) {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Below this, a difference from the server is treated as network jitter, not a seek.
const SEEK_THRESHOLD_MS = 750;
const DRIFT_CORRECTION = 0.3;

/**
 * Estimates the playback position between polls.
 *
 * A snapshot is { track: { key, durationMs }, positionMs, isPlaying, capturedAt, uncertaintyMs },
 * with capturedAt on the same clock as `now`.
 */
export class PlaybackClock {
  #now;
  #trackKey = null;
  #durationMs = 0;
  #playing = false;
  #baseMs = 0;
  #baseAt = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  get isPlaying() {
    return this.#playing;
  }

  position() {
    const elapsed = this.#playing ? this.#now() - this.#baseAt : 0;
    return Math.min(this.#durationMs || Infinity, Math.max(0, this.#baseMs + elapsed));
  }

  /** Fold in a fresh snapshot. Returns true if the position jumped (skip, seek, pause). */
  apply({ track, positionMs, isPlaying, capturedAt, uncertaintyMs = 0 }) {
    const now = this.#now();
    const reported = positionMs + (isPlaying ? now - capturedAt : 0);
    const local = this.position();
    const drift = reported - local;
    const continuous =
      track.key === this.#trackKey &&
      isPlaying &&
      this.#playing &&
      Math.abs(drift) < Math.max(SEEK_THRESHOLD_MS, uncertaintyMs);

    this.#trackKey = track.key;
    this.#durationMs = track.durationMs;
    this.#playing = isPlaying;
    // Ease small drift in, so a slow response doesn't make lines flicker back and forth.
    this.#baseMs = continuous ? local + drift * DRIFT_CORRECTION : reported;
    this.#baseAt = now;
    return !continuous;
  }

  reset() {
    this.#trackKey = null;
    this.#durationMs = 0;
    this.#playing = false;
    this.#baseMs = 0;
  }
}
