// Wires the modules to the page.

import { SPOTIFY_CLIENT_ID } from './config.js';
import { DemoLyrics, DemoPlayer } from './demo.js';
import { LrclibProvider } from './lrclib.js';
import { PlaybackClock, lineIndexAt } from './lyrics-timing.js';
import { LyricsView } from './lyrics-view.js';
import { PlaybackPoller } from './playback-poller.js';
import { SpotifyAuth, SpotifyPlayer } from './spotify.js';
import { ScreenWakeLock } from './wake-lock.js';

const OFFSET_KEY = 'lyrics.offsetMs';
const OFFSET_STEP_MS = 250;
const OFFSET_LIMIT_MS = 5000;

const $ = (id) => document.getElementById(id);
const boundFetch = (...args) => fetch(...args);

const redirectUri = new URL('./', location.href).href;
const auth = new SpotifyAuth({
  clientId: SPOTIFY_CLIENT_ID,
  redirectUri,
  storage: localStorage,
  fetch: boundFetch,
});
const clock = new PlaybackClock();
const view = new LyricsView($('lyrics'));
const wakeLock = new ScreenWakeLock((held) => ($('sleep-note').hidden = held));

let poller = null;
let lyricsSource = null;
let track = null;
let syncedLines = null;
let lyricsRequest = null;
let lineTimer = null;
let offsetMs = Number(localStorage.getItem(OFFSET_KEY)) || 0;

// ---- Playback ----

function start(player, lyrics, isDemo) {
  lyricsSource = lyrics;
  document.body.dataset.screen = 'player';
  $('demo-controls').hidden = !isDemo;
  $('exit').textContent = isDemo ? 'Exit demo' : 'Log out';
  view.showMessage('Checking what’s playing…');
  poller = new PlaybackPoller({ fetchPlayback: player.fetchPlayback, onSnapshot, onProblem });
  resume();
}

function resume() {
  if (!poller || document.visibilityState !== 'visible') return;
  wakeLock.acquire();
  poller.sync();
  tick(false); // Best local guess until the poll answers.
}

function suspend() {
  poller?.pause();
  clearTimeout(lineTimer);
}

function onSnapshot(snapshot) {
  setStatus('');
  if (!snapshot) {
    clock.reset();
    showTrack(null);
    view.showMessage('Nothing playing', 'Start a song in Spotify and it will show up here.');
    return;
  }
  const jumped = clock.apply(snapshot);
  if (snapshot.track.key !== track?.key) {
    showTrack(snapshot.track);
    loadLyrics(snapshot.track);
  }
  document.body.classList.toggle('paused', !snapshot.isPlaying);
  tick(!jumped);
}

function onProblem({ kind, error, retryInMs }) {
  if (kind === 'network') return setStatus('Reconnecting…');
  if (kind === 'rate-limit') {
    return setStatus(`Spotify asked us to slow down. Retrying in ${Math.ceil(retryInMs / 1000)} s`);
  }
  if (kind === 'halted') return setStatus('Spotify’s request limit was reached.', true);
  if (error.needsLogin) return stop(error.message);
  setStatus(error.message, true);
}

function stop(message = '') {
  suspend();
  lyricsRequest?.abort();
  wakeLock.release();
  poller = null;
  clock.reset();
  showTrack(null);
  setStatus('');
  document.body.dataset.screen = 'welcome';
  $('welcome-error').textContent = message;
}

function setStatus(text, canRetry = false) {
  $('status-text').textContent = text;
  $('retry').hidden = !canRetry;
  $('status').hidden = !text;
}

function showTrack(next) {
  track = next;
  syncedLines = null;
  if (!next) lyricsRequest?.abort();
  $('title').textContent = next?.title ?? '';
  $('artist').textContent = next?.artists.join(', ') ?? '';
  $('art').hidden = !next?.artUrl;
  if (next?.artUrl) $('art').src = next.artUrl;
  else $('art').removeAttribute('src');
}

// ---- Lyrics ----

async function loadLyrics(forTrack) {
  lyricsRequest?.abort();
  const { signal } = (lyricsRequest = new AbortController());
  if (forTrack.kind === 'ad') return view.showMessage('Ad break', 'Lyrics return with the next song.');
  if (forTrack.kind === 'episode') return view.showMessage('Podcast playing', 'Lyrics are only available for songs.');

  view.showMessage('Finding lyrics…');
  for (let attempt = 0; !signal.aborted; attempt++) {
    try {
      const lyrics = await lyricsSource.getLyrics(forTrack, { signal });
      if (!signal.aborted) showLyrics(lyrics);
      return;
    } catch (error) {
      if (signal.aborted) return;
      view.showMessage('Couldn’t load lyrics', 'Trying again shortly.');
      const wait = Math.max(error.retryAfterMs ?? 0, Math.min(60000, 4000 * 2 ** attempt));
      await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random() * 0.3)));
    }
  }
}

function showLyrics(lyrics) {
  if (lyrics.type === 'synced') {
    syncedLines = lyrics.lines;
    view.showSynced(syncedLines);
    tick(false);
  } else if (lyrics.type === 'plain') view.showPlain(lyrics.text);
  else if (lyrics.type === 'instrumental') view.showMessage('Instrumental', 'No words in this one.');
  else view.showMessage('No lyrics', 'None were found for this song.');
}

/** Highlight the current line, then sleep until the next one is due. */
function tick(animate = true) {
  clearTimeout(lineTimer);
  if (!syncedLines) return;
  const position = clock.position() - offsetMs;
  const index = lineIndexAt(syncedLines, position);
  view.setActive(index, animate);
  const next = syncedLines[index + 1];
  if (clock.isPlaying && next) {
    lineTimer = setTimeout(tick, Math.max(10, next.timeMs - position));
  }
}

// ---- Controls ----

function setOffset(ms) {
  offsetMs = Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, ms));
  localStorage.setItem(OFFSET_KEY, offsetMs);
  const seconds = `${Math.abs(offsetMs) / 1000} s`;
  $('offset').textContent = offsetMs === 0 ? 'In time' : `${seconds} ${offsetMs > 0 ? 'later' : 'earlier'}`;
  tick();
}

function startDemo() {
  const player = new DemoPlayer();
  $('demo-play').onclick = () => player.togglePlay();
  $('demo-skip').onclick = () => player.skip();
  $('demo-back').onclick = () => player.seekBy(-10000);
  $('demo-forward').onclick = () => player.seekBy(10000);
  start(player, new DemoLyrics(), true);
}

function startSpotify() {
  start(
    new SpotifyPlayer({ auth, fetch: boundFetch }),
    new LrclibProvider({ fetch: boundFetch, storage: localStorage }),
    false,
  );
}

$('login').addEventListener('click', async () => location.assign(await auth.createLoginUrl()));
$('demo').addEventListener('click', startDemo);
$('exit').addEventListener('click', () => {
  if ($('demo-controls').hidden) auth.logout();
  stop();
});
$('retry').addEventListener('click', () => {
  setStatus('');
  poller?.retry();
});
$('earlier').addEventListener('click', () => setOffset(offsetMs - OFFSET_STEP_MS));
$('later').addEventListener('click', () => setOffset(offsetMs + OFFSET_STEP_MS));
$('lyrics').addEventListener('click', () => document.body.classList.toggle('show-controls'));
// Safari can refuse the wake lock until the first tap.
document.addEventListener('click', () => poller && wakeLock.acquire());

document.addEventListener('visibilitychange', () =>
  document.visibilityState === 'visible' ? resume() : suspend(),
);
window.addEventListener('pageshow', resume);
window.addEventListener('focus', resume);
window.addEventListener('online', resume);

// ---- Startup ----

async function init() {
  // Spotify doesn't accept "localhost" as a redirect address, only the loopback IP.
  if (location.hostname === 'localhost') {
    const url = new URL(location.href);
    url.hostname = '127.0.0.1';
    return location.replace(url);
  }
  setOffset(offsetMs);
  $('redirect-uri').textContent = redirectUri;
  $('setup').hidden = Boolean(SPOTIFY_CLIENT_ID);
  $('login').disabled = !SPOTIFY_CLIENT_ID;

  const params = new URLSearchParams(location.search);
  if (params.has('code') || params.has('error')) {
    history.replaceState(null, '', redirectUri); // Don't leave the one-time code in the URL.
    try {
      await auth.completeLogin(params);
    } catch (error) {
      return stop(error.message);
    }
  }
  if (params.has('demo')) startDemo();
  else if (SPOTIFY_CLIENT_ID && auth.isLoggedIn) startSpotify();
  else stop();
}

init();
