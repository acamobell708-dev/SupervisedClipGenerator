import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from '../utils/AppError.js';

const endpoint = 'https://www.googleapis.com/upload/youtube/v3/videos';
const allowedHosts = new Set(['www.googleapis.com', 'youtube.googleapis.com']);
const uploadIdPattern = /^[\w-]{11}$/;

function validateSessionUrl(value) {
  let url;
  try {url = new URL(value);} catch {}
  if (url?.protocol !== 'https:' || !allowedHosts.has(url.host) || url.username || url.password ||
      url.pathname !== '/upload/youtube/v3/videos' || !url.searchParams.has('upload_id')) {
    throw new AppError('YouTube returned an invalid upload session.', 502, 'YOUTUBE_UPLOAD_SESSION');
  }
  return url.href;
}

async function uploadError(response) {
  const data = await response.json().catch(() => ({}));
  const reason = data.error?.errors?.[0]?.reason;
  const suffix = /^[a-zA-Z0-9_]+$/.test(reason || '') ? ' (' + reason + ')' : '';
  return new AppError('YouTube rejected the upload with HTTP ' + response.status + suffix + '.',
    502, 'YOUTUBE_UPLOAD_REJECTED');
}

export class YouTubeUploadClient {
  constructor({fetchImpl = fetch, pause = delay} = {}) {
    this.fetch = fetchImpl;
    this.pause = pause;
  }

  async start({accessToken, title, description, visibility, filePath}) {
    const {size} = await stat(filePath);
    if (!size || size > 50 * 1024 * 1024) throw new AppError('The rendered clip must be between 1 byte and 50 MB.', 422, 'YOUTUBE_UPLOAD_FILE');
    const response = await this.fetch(endpoint + '?uploadType=resumable&part=snippet,status&notifySubscribers=false', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: {Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json',
        'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4'},
      body: JSON.stringify({snippet: {title, description}, status: {privacyStatus: visibility}}),
    });
    if (!response.ok) throw await uploadError(response);
    return {url: validateSessionUrl(response.headers.get('location')), size};
  }

  async readResult(response) {
    const data = await response.json().catch(() => ({}));
    if (!uploadIdPattern.test(data.id || '')) throw new AppError('YouTube may have received this clip, but returned no video ID. Check YouTube Studio.', 502, 'YOUTUBE_UPLOAD_UNCONFIRMED');
    return {id: data.id, channelId: data.snippet?.channelId, visibility: data.status?.privacyStatus};
  }

  async probe(session, accessToken) {
    const response = await this.fetch(validateSessionUrl(session.url), {
      method: 'PUT', redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: {Authorization: 'Bearer ' + accessToken, 'Content-Length': '0', 'Content-Range': 'bytes */' + session.size},
    });
    if (response.ok) return {result: await this.readResult(response)};
    if ([404, 410].includes(response.status)) {
      throw new AppError('The upload session expired before its result could be confirmed. Check YouTube Studio for this clip before starting a new upload.', 409, 'YOUTUBE_UPLOAD_UNCONFIRMED');
    }
    if (response.status !== 308) throw await uploadError(response);
    const range = response.headers.get('range');
    const match = range?.match(/^bytes=0-(\d+)$/);
    const offset = match ? Number(match[1]) + 1 : 0;
    if ((range && !match) || offset >= session.size) throw new AppError('YouTube returned an invalid upload position. Check YouTube Studio.', 502, 'YOUTUBE_UPLOAD_UNCONFIRMED');
    return {offset};
  }

  async send(session, filePath, accessToken) {
    let offset = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const stream = createReadStream(filePath, {start: offset, end: session.size - 1});
      let response;
      try {
        response = await this.fetch(validateSessionUrl(session.url), {
          method: 'PUT', redirect: 'manual', duplex: 'half', signal: AbortSignal.timeout(180000),
          headers: {Authorization: 'Bearer ' + accessToken, 'Content-Type': 'video/mp4',
            'Content-Length': String(session.size - offset), 'Content-Range': 'bytes ' + offset + '-' + (session.size - 1) + '/' + session.size},
          body: stream,
        });
      } catch {
        // Check the session before resending any bytes after a lost response.
      } finally {stream.destroy();}
      if (response?.ok) return this.readResult(response);
      if (response && [400, 413, 415, 422].includes(response.status)) {
        const error = await uploadError(response);
        error.safeToRestart = true;
        throw error;
      }
      if (response && response.status !== 308 && response.status < 500 && ![408, 429].includes(response.status)) throw await uploadError(response);
      await response?.body?.cancel().catch(() => {});
      if (response?.status !== 308) await this.pause(500 * 2 ** attempt);
      const status = await this.probe(session, accessToken);
      if (status.result) return status.result;
      offset = status.offset;
    }
    throw new AppError('YouTube did not finish accepting this clip. Retry the batch to check its upload session.', 502, 'YOUTUBE_UPLOAD_INTERRUPTED');
  }
}
