import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { SpotifyAuth, SpotifyPlayer, codeChallenge, toSnapshot } from '../js/spotify.js';
import { FatalError, PlaybackPoller, RateLimitError, nextPollDelay } from '../js/playback-poller.js';

const memory = (seed = {}) => {
  const map = new Map(Object.entries(seed));
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};
const loggedIn = (expiresIn) =>
  memory({ 'spotify.tokens': JSON.stringify({ accessToken: 'A1', refreshToken: 'R1', expiresAt: Date.now() + expiresIn }) });
const makeAuth = (storage, fetch) =>
  new SpotifyAuth({ clientId: 'cid', redirectUri: 'https://x.test/app/', storage, fetch });

test('code challenge matches the RFC 7636 example', async () => {
  assert.equal(
    await codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('login round trip, and mismatched state is refused', async () => {
  let body;
  const auth = makeAuth(memory(), async (_, init) => {
    body = init.body;
    return Response.json({ access_token: 'A', refresh_token: 'R', expires_in: 3600 });
  });
  await auth.createLoginUrl();
  await assert.rejects(auth.completeLogin(new URLSearchParams({ code: 'c', state: 'evil' })));
  assert.equal(auth.isLoggedIn, false);

  const url = new URL(await auth.createLoginUrl());
  await auth.completeLogin(new URLSearchParams({ code: 'c', state: url.searchParams.get('state') }));
  assert.equal(await codeChallenge(body.get('code_verifier')), url.searchParams.get('code_challenge'));
  assert.equal(await auth.getAccessToken(), 'A');
});

test('concurrent refreshes share one request; missing refresh_token keeps the old one', async () => {
  const sent = [];
  const auth = makeAuth(loggedIn(-1), async (_, init) => {
    sent.push(init.body.get('refresh_token'));
    return Response.json({ access_token: `A${sent.length + 1}`, expires_in: 3600 });
  });
  assert.deepEqual(await Promise.all([auth.getAccessToken(), auth.getAccessToken()]), ['A2', 'A2']);
  assert.equal(await auth.getAccessToken('A2'), 'A3');
  assert.deepEqual(sent, ['R1', 'R1']);
});

test('expired refresh token logs out; a server error does not', async () => {
  const down = makeAuth(loggedIn(-1), async () => new Response('', { status: 503 }));
  await assert.rejects(down.getAccessToken());
  assert.equal(down.isLoggedIn, true);
  const expired = makeAuth(loggedIn(-1), async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await assert.rejects(expired.getAccessToken(), { needsLogin: true });
  assert.equal(expired.isLoggedIn, false);
});

test('player status handling', async () => {
  const run = (response) =>
    new SpotifyPlayer({ auth: { getAccessToken: async () => 'A' }, fetch: async () => response })
      .fetchPlayback({ signal: new AbortController().signal });
  assert.equal(await run(new Response(null, { status: 204 })), null);
  await assert.rejects(run(new Response('', { status: 403 })), FatalError);
  await assert.rejects(run(new Response('', { status: 429 })), { retryAfterMs: null, quota: false });
  await assert.rejects(run(new Response('', { status: 429, headers: { 'Retry-After': '9' } })), { retryAfterMs: 9000 });
  await assert.rejects(run(Response.json({ error: { reason: 'QUOTA_EXCEEDED' } }, { status: 429 })), { quota: true });
});

test('ads and empty items', () => {
  assert.equal(toSnapshot({ currently_playing_type: 'ad', item: null, is_playing: true }, 0, 0).track.kind, 'ad');
  assert.equal(toSnapshot({ currently_playing_type: 'unknown', item: null }, 0, 0), null);
});

const playing = (positionMs) => ({ track: { durationMs: 10000 }, positionMs, isPlaying: true, capturedAt: 0 });

test('polls just after a track ends', () => {
  assert.equal(nextPollDelay(playing(0), 0), 4000);
  assert.equal(nextPollDelay(playing(8000), 0), 2500);
  assert.equal(nextPollDelay(playing(10000), 0), 1000);
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('poller: returning to the page never overrides a rate-limit wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fetchPlayback = mock.fn(async () => { throw new RateLimitError(20000); });
  const poller = new PlaybackPoller({ fetchPlayback, onSnapshot() {}, onProblem() {} });
  poller.sync();
  t.mock.timers.tick(1);
  await flush();
  poller.pause();
  poller.sync();
  t.mock.timers.tick(19000);
  await flush();
  assert.equal(fetchPlayback.mock.callCount(), 1);
  t.mock.timers.tick(1500);
  await flush();
  assert.equal(fetchPlayback.mock.callCount(), 2);
  poller.pause();
});

test('poller: quota errors stop polling until the user retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const problems = [];
  const fetchPlayback = mock.fn(async () => { throw new RateLimitError(1000, true); });
  const poller = new PlaybackPoller({ fetchPlayback, onSnapshot() {}, onProblem: (p) => problems.push(p.kind) });
  poller.sync();
  t.mock.timers.tick(1);
  await flush();
  poller.sync();
  t.mock.timers.tick(600000);
  await flush();
  assert.deepEqual(problems, ['halted']);
  assert.equal(fetchPlayback.mock.callCount(), 1);
  poller.retry();
  t.mock.timers.tick(1);
  await flush();
  assert.equal(fetchPlayback.mock.callCount(), 2);
});
