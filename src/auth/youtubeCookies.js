import { createHmac, timingSafeEqual } from 'node:crypto';

// Adapted from YoutubeChannelAnalyser's signed HttpOnly session cookies.
export const SESSION_COOKIE = 'scg_youtube_session';
export const STATE_COOKIE = 'scg_youtube_state';
export const COOKIE_OPTIONS = {httpOnly: true, sameSite: 'lax', path: '/'};

export function readCookie(request, name) {
  const prefix = name + '=';
  return request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
}

export function signSession(id, secret) {
  return id + '.' + createHmac('sha256', secret).update(id).digest('base64url');
}

export function sessionId(request, secret) {
  const value = readCookie(request, SESSION_COOKIE);
  if (!secret || !/^[\w-]{43}\.[\w-]{43}$/.test(value || '')) return null;
  const id = value.split('.')[0];
  return timingSafeEqual(Buffer.from(value), Buffer.from(signSession(id, secret))) ? id : null;
}
