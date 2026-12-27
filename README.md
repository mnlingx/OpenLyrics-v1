# OpenLyrics

Live synced lyrics for whatever you're playing on Spotify, built for an iPhone on a car mount.
Plain HTML, CSS and JavaScript: no backend, no build step. Needs iOS 17.4 or later.

## Run locally

    python3 -m http.server 8000

Open <http://127.0.0.1:8000/>, or <http://127.0.0.1:8000/?demo> for demo mode, which needs no login.
Run the tests with `node --test tests/*.mjs` (Node 22.7 or later).

## Set up Spotify

1. In the [Spotify dashboard](https://developer.spotify.com/dashboard), create an app. The account needs Premium.
2. Add the exact address of the page, including the trailing slash, as a redirect URI.
   For local use, also add `http://127.0.0.1:8000/`. Spotify doesn't accept `localhost`.
3. Put the Client ID in `js/config.js`. Never add the Client Secret.

Spotify logins last 180 days, then the app asks you to log in again.

## Using it

- The round button opens settings: text size, lyric timing and disconnect. In demo mode it also has playback buttons.
- Colours come from the album art. Without readable art, the default palette is used.
- **Earlier / Later** shifts the lyrics to make up for Bluetooth or car audio delay. Both settings are remembered.
- Skips, seeks and pauses are picked up at the next poll, within about 5 seconds.

## Code

| File | Job | Uses the DOM |
| --- | --- | --- |
| `js/spotify.js` | PKCE login, token refresh, currently-playing request | No |
| `js/playback-poller.js` | When to poll, rate limits, backoff | No |
| `js/lyrics-timing.js` | LRC parsing, current line, local playback clock | No |
| `js/lrclib.js` | Finding and caching lyrics | No |
| `js/demo.js` | Pretend player and lyrics for demo mode | No |
| `js/album-colors.js` | Theme colours from the album art | Canvas only |
| `js/lyrics-view.js`, `js/wake-lock.js`, `js/app.js` | Display, screen wake lock, wiring | Yes |

The player and the timing code only share a snapshot object:
`{ track, positionMs, isPlaying, capturedAt, uncertaintyMs }`.

The default palette and all sizes are CSS variables at the top of `css/style.css`.

Lyrics come from [LRCLIB](https://lrclib.net). The font is [Figtree](https://github.com/erikdkennedy/figtree), under the licence in `fonts/OFL.txt`.
