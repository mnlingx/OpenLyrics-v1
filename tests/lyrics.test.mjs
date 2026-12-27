import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClock, lineIndexAt, parseLrc } from '../js/lyrics-timing.js';
import { LrclibProvider, pickBestMatch, simplifyTitle } from '../js/lrclib.js';

const memory = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};

test('parseLrc handles repeats, fractions, word tags, gaps and offset', () => {
  const lines = parseLrc('[ar:X]\n[offset:+500]\n[00:10.5]<00:10.5>Hi <00:11.0>there\n[00:02.25][01:00.123]Chorus\n[00:20.00]\n');
  assert.deepEqual(lines, [
    { timeMs: 1750, text: 'Chorus' },
    { timeMs: 10000, text: 'Hi there' },
    { timeMs: 19500, text: '' },
    { timeMs: 59623, text: 'Chorus' },
  ]);
});

test('lineIndexAt', () => {
  const lines = [{ timeMs: 1000 }, { timeMs: 2000 }];
  assert.deepEqual([0, 999, 1000, 1999, 2000, 9e9].map((t) => lineIndexAt(lines, t)), [-1, -1, 0, 0, 1, 1]);
  assert.equal(lineIndexAt([], 5), -1);
});

test('clock advances, eases jitter, and snaps on seek, pause and track change', () => {
  let now = 0;
  const clock = new PlaybackClock(() => now);
  const snap = (positionMs, isPlaying = true, key = 'a') =>
    clock.apply({ track: { key, durationMs: 100000 }, positionMs, isPlaying, capturedAt: now });
  assert.equal(snap(1000), true);
  now = 4000;
  assert.equal(clock.position(), 5000);
  assert.equal(snap(5200), false);
  assert.equal(clock.position(), 5060);
  assert.equal(snap(40000), true);
  assert.equal(clock.position(), 40000);
  snap(41000, false);
  now = 9000;
  assert.equal(clock.position(), 41000);
  assert.equal(snap(41000, true, 'b'), true);
  now = 1e6;
  assert.equal(clock.position(), 100000);
});

test('clock accounts for response latency', () => {
  const clock = new PlaybackClock(() => 1000);
  clock.apply({ track: { key: 'a', durationMs: 9e5 }, positionMs: 5000, isPlaying: true, capturedAt: 800 });
  assert.equal(clock.position(), 5200);
});

test('simplifyTitle', () => {
  assert.equal(simplifyTitle('Heroes - 2017 Remaster'), 'Heroes');
  assert.equal(simplifyTitle('Stay (feat. Someone)'), 'Stay');
  assert.equal(simplifyTitle('(I Can’t Get No) Satisfaction'), '(I Can’t Get No) Satisfaction');
});

const track = { key: 't', title: 'Song', artists: ['Beyoncé'], album: 'A', durationMs: 200000 };

test('pickBestMatch never uses timing from a different-length recording', () => {
  const record = { trackName: 'song', artistName: 'Beyonce', plainLyrics: 'p', syncedLyrics: '[00:01.00]s' };
  assert.equal(pickBestMatch([{ ...record, duration: 240 }], track).syncedLyrics, null);
  assert.equal(pickBestMatch([{ ...record, duration: 240 }, { ...record, duration: 201 }], track).duration, 201);
  assert.equal(pickBestMatch([{ ...record, artistName: 'Other', duration: 200 }], track), null);
});

test('provider falls back get → search, and caches hits', async () => {
  const urls = [];
  const provider = new LrclibProvider({
    storage: memory(),
    fetch: async (url) => {
      urls.push(url);
      return url.includes('/get?')
        ? new Response('{}', { status: 404 })
        : Response.json([{ trackName: 'Song', artistName: 'Beyoncé', duration: 200, syncedLyrics: '[00:01.00]s' }]);
    },
  });
  const signal = new AbortController().signal;
  assert.equal((await provider.getLyrics(track, { signal })).type, 'synced');
  assert.equal((await provider.getLyrics(track, { signal })).type, 'synced');
  assert.equal(urls.length, 2);
});

test('provider reports outages instead of "no lyrics"', async () => {
  const provider = new LrclibProvider({
    storage: memory(),
    fetch: async () => new Response('', { status: 429, headers: { 'Retry-After': '7' } }),
  });
  await assert.rejects(provider.getLyrics(track, { signal: new AbortController().signal }), { retryAfterMs: 7000 });
});
