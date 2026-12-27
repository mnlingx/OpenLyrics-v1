// Demo mode: a pretend player and lyrics source with the same interfaces as the real ones.
// Like Spotify, control changes are only noticed at the next poll. That is what is being tested.

import { parseLrc } from './lyrics-timing.js';

const SYNCED = `[00:02.00]This is a demo, no login required
[00:06.00]Every line arrives right on time
[00:10.00]Pause me, and the words will wait
[00:14.00]Skip ahead, and they catch up in a moment
[00:19.00]
[00:24.00]That was a gap with nothing to sing
[00:28.00]Here is a much longer line, to check that the text wraps neatly on a narrow phone screen
[00:34.00]Turn the phone sideways
[00:37.00]The current line should stay in view
[00:41.00]Leave for another app, then come back
[00:45.00]The clock will find its place again
[00:49.00]Quick
[00:50.00]little
[00:51.00]lines
[00:52.00]in a row
[00:55.00]And that's the end of the demo song`;

const PLAIN = `These words have no timestamps
So nothing here is highlighted

You can scroll them by hand
From the top to the bottom

This is the plain-lyrics fallback
For songs without synced lyrics

Skip again to see
What happens when nothing is found`;

// Between them, these reach every player screen and a bright, dark, grey and two-colour cover.
const TRACKS = [
  { title: 'Right on Time', cover: 'sunset', durationMs: 60000, lyrics: { type: 'synced', lines: parseLrc(SYNCED) } },
  { title: 'No Timestamps', cover: 'night', durationMs: 45000, lyrics: { type: 'plain', text: PLAIN } },
  { title: 'Nothing Found', cover: 'mono', durationMs: 30000, lyrics: { type: 'none' } },
  { title: 'No Words', cover: 'boat', durationMs: 30000, lyrics: { type: 'instrumental' } },
  { nothingPlaying: true, durationMs: 15000 },
].map(({ cover, ...track }, i) => ({
  ...track,
  key: `demo:${i}`,
  kind: 'track',
  artists: ['Demo Mode'],
  album: 'Demo',
  artUrl: cover ? `demo/${cover}.svg` : null,
}));

export class DemoPlayer {
  #index = 0;
  #position = 0;
  #at = Date.now();
  #playing = true;

  #advance() {
    const now = Date.now();
    if (this.#playing) this.#position += now - this.#at;
    this.#at = now;
    while (this.#position >= TRACKS[this.#index].durationMs) {
      this.#position -= TRACKS[this.#index].durationMs;
      this.#index = (this.#index + 1) % TRACKS.length;
    }
  }

  togglePlay() {
    this.#advance();
    this.#playing = !this.#playing;
  }

  skip() {
    this.#advance();
    this.#index = (this.#index + 1) % TRACKS.length;
    this.#position = 0;
  }

  seekBy(ms) {
    this.#advance();
    this.#position = Math.max(0, Math.min(TRACKS[this.#index].durationMs - 1, this.#position + ms));
  }

  fetchPlayback = async () => {
    const sentAt = Date.now();
    this.#advance();
    const { lyrics, nothingPlaying, ...track } = TRACKS[this.#index];
    const snapshot = { track, positionMs: this.#position, isPlaying: this.#playing, capturedAt: this.#at };
    await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 150));
    if (nothingPlaying) return null;
    return { ...snapshot, uncertaintyMs: (Date.now() - sentAt) / 2 };
  };
}

export class DemoLyrics {
  async getLyrics(track) {
    return TRACKS.find((t) => t.key === track.key).lyrics;
  }
}
