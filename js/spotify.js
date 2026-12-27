// Spotify: login (Authorization Code with PKCE) and the currently-playing endpoint.
// No DOM access. Storage and fetch are injected, so the flow maps directly to a native port.

import { FatalError, RateLimitError } from './playback-poller.js';

const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const NOW_PLAYING_URL =
  'https://api.spotify.com/v1/me/player/currently-playing?additional_types=track,episode';
const SCOPE = 'user-read-currently-playing';

const TOKENS_KEY = 'spotify.tokens';
const PENDING_KEY = 'spotify.pendingLogin';
const EXPIRY_MARGIN_MS = 60000;
const TOKEN_TIMEOUT_MS = 20000;

const base64Url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomString = () => base64Url(crypto.getRandomValues(new Uint8Array(48)));

export async function codeChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

async function rateLimitFrom(response) {
  const body = await response.json().catch(() => null);
  const reason = body?.reason ?? body?.error?.reason;
  // Number(null) is 0, so check for a missing (or CORS-hidden) header first.
  const header = response.headers.get('Retry-After');
  const seconds = header === null ? NaN : Number(header);
  return new RateLimitError(
    Number.isFinite(seconds) ? Math.max(1, seconds) * 1000 : null,
    reason === 'QUOTA_EXCEEDED',
  );
}

export class SpotifyAuth {
  #clientId;
  #redirectUri;
  #storage;
  #fetch;
  #refreshing = null;

  constructor({ clientId, redirectUri, storage, fetch }) {
    this.#clientId = clientId;
    this.#redirectUri = redirectUri;
    this.#storage = storage;
    this.#fetch = fetch;
  }

  get isLoggedIn() {
    return this.#tokens !== null;
  }

  get #tokens() {
    try {
      return JSON.parse(this.#storage.getItem(TOKENS_KEY));
    } catch {
      return null;
    }
  }

  logout() {
    this.#storage.removeItem(TOKENS_KEY);
  }

  /** Remembers a fresh verifier and state, and returns the URL to send the user to. */
  async createLoginUrl() {
    const verifier = randomString();
    const state = randomString();
    this.#storage.setItem(PENDING_KEY, JSON.stringify({ verifier, state }));
    return `${AUTHORIZE_URL}?${new URLSearchParams({
      client_id: this.#clientId,
      response_type: 'code',
      redirect_uri: this.#redirectUri,
      scope: SCOPE,
      state,
      code_challenge_method: 'S256',
      code_challenge: await codeChallenge(verifier),
    })}`;
  }

  /** Finish login from the redirect's query parameters. Throws if it did not succeed. */
  async completeLogin(params) {
    const pending = JSON.parse(this.#storage.getItem(PENDING_KEY) ?? 'null');
    this.#storage.removeItem(PENDING_KEY);
    if (!pending || params.get('state') !== pending.state) {
      throw new Error('That login link was out of date. Please log in again.');
    }
    if (params.has('error')) {
      throw new Error(
        params.get('error') === 'access_denied'
          ? 'Spotify access was declined.'
          : `Spotify login failed (${params.get('error')}).`,
      );
    }
    const response = await this.#postToken({
      grant_type: 'authorization_code',
      code: params.get('code'),
      redirect_uri: this.#redirectUri,
      code_verifier: pending.verifier,
    });
    if (!response.ok) throw new Error(`Spotify login failed (${response.status}). Please try again.`);
    this.#save(await response.json());
  }

  /** A valid access token. Pass the token Spotify just rejected to force a new one. */
  async getAccessToken(rejected = null) {
    const usable = this.#usableToken(rejected);
    if (usable) return usable;
    this.#refreshing ??= this.#refresh(rejected).finally(() => (this.#refreshing = null));
    return this.#refreshing;
  }

  #usableToken(rejected) {
    const tokens = this.#tokens;
    if (!tokens) throw new FatalError('Please log in to Spotify.', { needsLogin: true });
    const fresh = tokens.accessToken !== rejected && tokens.expiresAt - EXPIRY_MARGIN_MS > Date.now();
    return fresh ? tokens.accessToken : null;
  }

  #refresh(rejected) {
    const run = async () => {
      // Another tab may have refreshed while this one waited for the lock.
      const usable = this.#usableToken(rejected);
      if (usable) return usable;
      const { refreshToken } = this.#tokens;
      const response = await this.#postToken({ grant_type: 'refresh_token', refresh_token: refreshToken });
      if (response.status === 429) throw await rateLimitFrom(response);
      if (response.status >= 500) throw new Error(`Spotify token service error ${response.status}`);
      if (!response.ok) {
        // Refresh tokens expire 180 days after login, or when access is revoked.
        this.logout();
        throw new FatalError('Your Spotify login has expired. Please log in again.', { needsLogin: true });
      }
      const data = await response.json();
      if (!this.#tokens) throw new FatalError('Logged out.', { needsLogin: true });
      return this.#save(data, refreshToken);
    };
    // Refresh tokens can be single-use, so two tabs must not refresh at once.
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request('spotify-token-refresh', run) : run();
  }

  #save(data, previousRefreshToken) {
    this.#storage.setItem(
      TOKENS_KEY,
      JSON.stringify({
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? previousRefreshToken,
        expiresAt: Date.now() + data.expires_in * 1000,
      }),
    );
    return data.access_token;
  }

  #postToken(fields) {
    return this.#fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ client_id: this.#clientId, ...fields }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  }
}

/** Convert Spotify's response into the app's own snapshot shape, or null if nothing is playing. */
export function toSnapshot(data, sentAt, receivedAt) {
  const isAd = data?.currently_playing_type === 'ad';
  const item = data?.item;
  if (!item && !isAd) return null;
  const isEpisode = item?.type === 'episode';
  const images = item?.album?.images ?? item?.images ?? [];
  return {
    track: {
      key: item?.uri ?? 'ad',
      kind: isAd ? 'ad' : isEpisode ? 'episode' : 'track',
      title: item?.name ?? 'Advertisement',
      artists: isEpisode ? [item.show?.name].filter(Boolean) : (item?.artists ?? []).map((a) => a.name),
      album: item?.album?.name ?? '',
      durationMs: item?.duration_ms ?? 0,
      // Spotify lists images largest first; the smallest that is still sharp will do.
      artUrl: (images.findLast((image) => image.width >= 128) ?? images[0])?.url ?? null,
    },
    positionMs: data.progress_ms ?? 0,
    isPlaying: Boolean(data.is_playing),
    // Assume the server read the position halfway through the round trip.
    capturedAt: (sentAt + receivedAt) / 2,
    uncertaintyMs: (receivedAt - sentAt) / 2,
  };
}

export class SpotifyPlayer {
  #auth;
  #fetch;

  constructor({ auth, fetch }) {
    this.#auth = auth;
    this.#fetch = fetch;
  }

  fetchPlayback = async ({ signal }) => {
    let token = await this.#auth.getAccessToken();
    let result = await this.#request(token, signal);
    if (result.response.status === 401) {
      token = await this.#auth.getAccessToken(token);
      result = await this.#request(token, signal);
    }
    const { response, sentAt, receivedAt } = result;
    switch (response.status) {
      case 200:
        return toSnapshot(await response.json(), sentAt, receivedAt);
      case 204:
        return null;
      case 401:
        throw new FatalError('Spotify rejected the login. Please log in again.', { needsLogin: true });
      case 403:
        throw new FatalError(
          'Spotify refused access. The app owner needs Premium, and other listeners must be added under User Management.',
        );
      case 429:
        throw await rateLimitFrom(response);
      default:
        throw new Error(`Spotify error ${response.status}`);
    }
  };

  async #request(token, signal) {
    const sentAt = Date.now();
    const response = await this.#fetch(NOW_PLAYING_URL, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return { response, sentAt, receivedAt: Date.now() };
  }
}
