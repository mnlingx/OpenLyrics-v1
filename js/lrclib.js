// Finds lyrics on LRCLIB. No DOM access.
// Results are { type: 'synced', lines } | { type: 'plain', text } | { type: 'instrumental' } | { type: 'none' }.

import { parseLrc } from './lyrics-timing.js';

const API = 'https://lrclib.net/api';
const CACHE_KEY = 'lyrics.cache.v1';
const CACHE_SIZE = 60;
const TIMEOUT_MS = 12000;
const REQUEST_GAP_MS = 250; // LRCLIB asks clients to space requests out.
// Synced lyrics from a recording of a different length would drift.
const SYNC_TOLERANCE_S = 3;

export class LyricsServiceError extends Error {
  constructor(message, retryAfterMs = 0) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

/** Remove "(feat. X)", "- Remastered 2011" and similar, which vary between catalogues. */
export function simplifyTitle(title) {
  const simple = title
    .replace(/\s*[([](?:feat\.?|ft\.?|featuring|with)\s[^)\]]*[)\]]/gi, '')
    .replace(/\s*[([][^)\]]*\b(?:remaster(?:ed)?|version|edit|mono|stereo)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+[^-]*\b(?:remaster(?:ed)?|version|edit|mono|stereo|live|from)\b.*$/i, '')
    .trim();
  return simple || title;
}

const normalize = (text) => {
  const lower = text.toLowerCase();
  return lower.normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '') || lower.trim();
};

export function pickBestMatch(candidates, track) {
  const title = normalize(simplifyTitle(track.title));
  const artists = track.artists.map(normalize);
  const matches = candidates
    .filter((c) => {
      const artist = normalize(c.artistName ?? '');
      return (
        normalize(simplifyTitle(c.trackName ?? '')) === title &&
        artists.some((a) => artist.includes(a) || (artist && a.includes(artist)))
      );
    })
    .map((c) => ({ ...c, gap: Math.abs((c.duration ?? Infinity) - track.durationMs / 1000) }))
    .sort((a, b) => a.gap - b.gap);
  return (
    matches.find((c) => c.syncedLyrics && c.gap <= SYNC_TOLERANCE_S) ??
    matches.find((c) => c.instrumental && c.gap <= SYNC_TOLERANCE_S) ??
    // Words without timing are still right for a different-length recording.
    matches
      .filter((c) => c.plainLyrics)
      .map((c) => ({ ...c, syncedLyrics: null }))[0] ??
    null
  );
}

function toLyrics(record) {
  if (record?.syncedLyrics) {
    const lines = parseLrc(record.syncedLyrics);
    if (lines.some((line) => line.text)) return { type: 'synced', lines };
  }
  if (record?.plainLyrics?.trim()) return { type: 'plain', text: record.plainLyrics.trim() };
  if (record?.instrumental) return { type: 'instrumental' };
  return { type: 'none' };
}

export class LrclibProvider {
  #fetch;
  #storage;
  #misses = new Set();

  constructor({ fetch, storage }) {
    this.#fetch = fetch;
    this.#storage = storage;
  }

  async getLyrics(track, { signal }) {
    if (this.#misses.has(track.key)) return { type: 'none' };
    const cached = this.#readCache().find(([key]) => key === track.key);
    if (cached) return cached[1];

    const lyrics = await this.#lookUp(track, signal);
    if (lyrics.type === 'none') this.#misses.add(track.key);
    else this.#writeCache(track.key, lyrics);
    return lyrics;
  }

  async #lookUp(track, signal) {
    const query = { track_name: track.title, artist_name: track.artists[0] ?? '' };
    const seconds = Math.round(track.durationMs / 1000);
    const exact = toLyrics(
      await this.#get('/get', {
        ...query,
        ...(track.album && { album_name: track.album }),
        ...(seconds >= 1 && seconds <= 3600 && { duration: seconds }),
      }, signal),
    );
    if (exact.type === 'synced' || exact.type === 'instrumental') return exact;

    await new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS));
    signal.throwIfAborted();
    const results = await this.#get('/search', { ...query, track_name: simplifyTitle(track.title) }, signal);
    const found = toLyrics(pickBestMatch(results ?? [], track));
    return found.type === 'synced' || exact.type === 'none' ? found : exact;
  }

  async #get(path, params, signal) {
    const response = await this.#fetch(`${API}${path}?${new URLSearchParams(params)}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      referrerPolicy: 'no-referrer',
    });
    if (response.ok) return response.json();
    if (response.status === 429 || response.status >= 500) {
      const seconds = Number(response.headers.get('Retry-After')) || 0;
      throw new LyricsServiceError(`LRCLIB error ${response.status}`, seconds * 1000);
    }
    return null; // 404 and other client errors: nothing usable for this track.
  }

  #readCache() {
    try {
      return JSON.parse(this.#storage.getItem(CACHE_KEY)) ?? [];
    } catch {
      return [];
    }
  }

  #writeCache(key, lyrics) {
    try {
      const entries = [[key, lyrics], ...this.#readCache()].slice(0, CACHE_SIZE);
      this.#storage.setItem(CACHE_KEY, JSON.stringify(entries));
    } catch {
      // Storage full or unavailable: caching is optional.
    }
  }
}
