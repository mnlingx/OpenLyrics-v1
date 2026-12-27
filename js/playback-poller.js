// Decides when to ask "what is playing?". Works with any fetchPlayback({ signal }) that
// resolves to a snapshot (see lyrics-timing.js) or null, so Spotify and demo mode share it.

export class RateLimitError extends Error {
  /** quota: true means the server asked us not to retry automatically. */
  constructor(retryAfterMs = null, quota = false) {
    super(quota ? 'Quota exceeded' : 'Rate limited');
    this.retryAfterMs = retryAfterMs;
    this.quota = quota;
  }
}

/** An error that polling again cannot fix, e.g. an expired login. */
export class FatalError extends Error {
  constructor(message, { needsLogin = false } = {}) {
    super(message);
    this.needsLogin = needsLogin;
  }
}

export const POLL = {
  playingMs: 4000,
  pausedMs: 5000,
  idleMs: 10000,
  minMs: 1000,
  afterTrackEndMs: 500,
  timeoutMs: 8000,
  maxBackoffMs: 30000,
  maxRateLimitRetries: 5,
};

export function nextPollDelay(snapshot, now) {
  if (!snapshot) return POLL.idleMs;
  if (!snapshot.isPlaying) return POLL.pausedMs;
  const { durationMs } = snapshot.track;
  if (!durationMs) return POLL.playingMs;
  // Poll just after the track should end, so the next song shows up promptly.
  const remaining = durationMs - snapshot.positionMs - (now - snapshot.capturedAt);
  return Math.max(POLL.minMs, Math.min(POLL.playingMs, remaining + POLL.afterTrackEndMs));
}

export class PlaybackPoller {
  #fetchPlayback;
  #onSnapshot;
  #onProblem;
  #timer = null;
  #abort = null;
  #running = false;
  #halted = false;
  #failures = 0;
  #rateLimits = 0;
  #blockedUntil = 0;
  #lastStart = -Infinity;

  /**
   * onSnapshot(snapshot | null) runs after each successful poll.
   * onProblem({ kind: 'network' | 'rate-limit' | 'halted' | 'fatal', error, retryInMs }) after a failed one.
   */
  constructor({ fetchPlayback, onSnapshot, onProblem }) {
    this.#fetchPlayback = fetchPlayback;
    this.#onSnapshot = onSnapshot;
    this.#onProblem = onProblem;
  }

  /** Start, or re-sync right now if already running. Never overrides a rate-limit wait. */
  sync() {
    if (this.#halted) return;
    // Returning to a page fires several events at once; one request is enough.
    if (this.#running && Date.now() - this.#lastStart < POLL.minMs) return;
    this.#running = true;
    this.#schedule(Math.max(0, this.#blockedUntil - Date.now()));
  }

  /** Stop polling, e.g. while the page is hidden. sync() resumes. */
  pause() {
    this.#running = false;
    clearTimeout(this.#timer);
    this.#abort?.abort();
    this.#abort = null;
  }

  /** The user explicitly asked to try again after a halt. */
  retry() {
    this.#halted = false;
    this.#rateLimits = 0;
    this.#blockedUntil = 0;
    this.#lastStart = -Infinity;
    this.sync();
  }

  #schedule(delayMs) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#poll(), delayMs);
  }

  async #poll() {
    this.#abort?.abort(); // A request suspended with the page would have useless timing.
    const abort = (this.#abort = new AbortController());
    this.#lastStart = Date.now();
    const timeout = setTimeout(() => abort.abort(), POLL.timeoutMs);
    const aborted = new Promise((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
    });
    let snapshot;
    let failure = null;
    try {
      snapshot = await Promise.race([this.#fetchPlayback({ signal: abort.signal }), aborted]);
    } catch (error) {
      failure = error;
    }
    clearTimeout(timeout);
    if (this.#abort !== abort) return; // Paused or superseded meanwhile.
    this.#abort = null;

    if (failure) return this.#handleFailure(failure);
    this.#failures = 0;
    this.#rateLimits = 0;
    this.#schedule(nextPollDelay(snapshot, Date.now()));
    this.#onSnapshot(snapshot);
  }

  #handleFailure(error) {
    if (error instanceof FatalError) {
      this.#halted = true;
      this.pause();
      return this.#onProblem({ kind: 'fatal', error });
    }
    if (error instanceof RateLimitError) {
      this.#rateLimits++;
      if (error.quota || this.#rateLimits > POLL.maxRateLimitRetries) {
        this.#halted = true;
        this.pause();
        return this.#onProblem({ kind: 'halted', error });
      }
      const wait = error.retryAfterMs ?? 5000 * 2 ** (this.#rateLimits - 1);
      this.#blockedUntil = Date.now() + wait;
      this.#schedule(wait);
      return this.#onProblem({ kind: 'rate-limit', error, retryInMs: wait });
    }
    const wait = Math.min(POLL.maxBackoffMs, 2000 * 2 ** this.#failures++);
    this.#schedule(wait);
    this.#onProblem({ kind: 'network', error, retryInMs: wait });
  }
}
