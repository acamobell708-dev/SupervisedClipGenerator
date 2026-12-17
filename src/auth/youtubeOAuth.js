import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../utils/AppError.js';

// Adapted from YoutubeChannelAnalyser's GoogleOAuthService.
const scopes = ['youtube.upload', 'youtube.readonly'].map(scope => 'https://www.googleapis.com/auth/' + scope);
const random = () => randomBytes(32).toString('base64url');
const SESSION_MS = 4 * 60 * 60 * 1000;
const STATE_MS = 10 * 60 * 1000;

export class YouTubeOAuth {
  constructor({clientId, clientSecret, redirectUri, sessionSecret, fetchImpl = fetch, now = Date.now}) {
    Object.assign(this, {clientId, clientSecret, redirectUri, sessionSecret, fetch: fetchImpl, now});
    this.pending = new Map();
    this.sessions = new Map();
    try {
      const url = new URL(redirectUri);
      if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) &&
          url.pathname === '/auth/google/callback' && !url.search && !url.hash && !url.username && !url.password) this.origin = url.origin;
    } catch {}
  }

  get configured() {
    return Boolean(this.clientId && this.clientSecret && this.origin && this.sessionSecret?.length >= 32);
  }

  prune() {
    for (const records of [this.pending, this.sessions]) {
      for (const [id, record] of records) if (record.expires <= this.now()) records.delete(id);
    }
  }

  begin() {
    if (!this.configured) throw new AppError('Configure Google OAuth to connect YouTube.', 503, 'UPLOAD_AUTH_CONFIG');
    this.prune();
    if (this.pending.size >= 64) throw new AppError('Too many pending sign-ins. Try again shortly.', 429, 'UPLOAD_AUTH_BUSY');
    const state = random(), verifier = random();
    this.pending.set(state, {verifier, expires: this.now() + STATE_MS});
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: this.clientId, redirect_uri: this.redirectUri, response_type: 'code', scope: scopes.join(' '),
      access_type: 'offline', prompt: 'consent select_account', state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    return {url: url.href, state, maxAge: STATE_MS};
  }

  async token(fields) {
    const response = await this.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({client_id: this.clientId, client_secret: this.clientSecret, ...fields}),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.access_token !== 'string' || !result.access_token) {
      throw new AppError('Google authorisation failed. Reconnect YouTube and check the OAuth settings.', 401, 'UPLOAD_AUTH_FAILED');
    }
    return result;
  }

  async complete({code, state, expectedState, previousId}) {
    this.prune();
    const pending = typeof state === 'string' && state === expectedState && this.pending.get(state);
    if (!pending || typeof code !== 'string' || !code) throw new AppError('Sign-in expired or was declined. Try connecting again.', 400, 'UPLOAD_AUTH_STATE');
    this.pending.delete(state);
    const token = await this.token({grant_type: 'authorization_code', code, code_verifier: pending.verifier, redirect_uri: this.redirectUri});
    const granted = token.scope ? token.scope.split(/\s+/) : scopes;
    if (!scopes.every(scope => granted.includes(scope))) throw new AppError('Grant both YouTube permissions to verify the destination channel and upload.', 403, 'UPLOAD_AUTH_SCOPE');
    const url = new URL('https://www.googleapis.com/youtube/v3/channels');
    url.search = new URLSearchParams({part: 'snippet', mine: 'true', maxResults: '2', fields: 'nextPageToken,items(id,snippet/title)'});
    const response = await this.fetch(url, {headers: {Authorization: 'Bearer ' + token.access_token}, redirect: 'error', signal: AbortSignal.timeout(15000)});
    const data = await response.json().catch(() => ({}));
    const channel = data.items?.[0];
    if (!response.ok || data.items?.length !== 1 || data.nextPageToken || !/^UC[\w-]{22}$/.test(channel?.id || '')) {
      throw new AppError('Could not identify a single upload destination. Sign in again and choose the YouTube channel you want to use.', 403, 'UPLOAD_CHANNEL_UNVERIFIED');
    }
    if (this.sessions.size >= 32 && !this.sessions.has(previousId)) throw new AppError('Too many connected sessions. Disconnect an existing session first.', 429, 'UPLOAD_AUTH_BUSY');
    this.sessions.delete(previousId);
    const id = random();
    this.sessions.set(id, {
      channel: {id: channel.id, title: channel.snippet?.title || channel.id},
      accessToken: token.access_token, refreshToken: token.refresh_token, tokenExpiry: this.now() + (token.expires_in || 3600) * 1000,
      expires: this.now() + SESSION_MS,
    });
    return {id, maxAge: SESSION_MS};
  }

  session(id) {
    this.prune();
    return this.sessions.get(id);
  }

  disconnect(id) {
    this.sessions.delete(id);
  }

  async accessToken(id) {
    const session = this.session(id);
    if (!session) throw new AppError('Connect your YouTube channel first.', 401, 'UPLOAD_AUTH_REQUIRED');
    if (session.tokenExpiry > this.now() + 60000) return session.accessToken;
    if (!session.refreshToken) throw new AppError('Your YouTube connection expired. Reconnect to continue.', 401, 'UPLOAD_AUTH_REQUIRED');
    session.refresh ??= this.token({grant_type: 'refresh_token', refresh_token: session.refreshToken}).then(token => {
      session.accessToken = token.access_token;
      session.tokenExpiry = this.now() + (token.expires_in || 3600) * 1000;
      if (token.refresh_token) session.refreshToken = token.refresh_token;
      return session.accessToken;
    }).finally(() => {session.refresh = null;});
    return session.refresh;
  }
}
