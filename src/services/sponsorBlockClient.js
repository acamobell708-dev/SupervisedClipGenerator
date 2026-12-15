import { createHash } from 'node:crypto';
import { withDeadline } from '../utils/asyncWork.js';

export class SponsorBlockClient {
  constructor({fetchImpl = fetch, timeoutMs = 2500, cacheTtlMs = 300000, now = Date.now} = {}) {
    Object.assign(this, {fetch: fetchImpl, timeoutMs, cacheTtlMs, now});
    this.cache = new Map();
  }

  async getSegments(videoId, {signal} = {}) {
    signal?.throwIfAborted();
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new Error('Invalid video ID.');
    const cached = this.cache.get(videoId);
    if (cached?.expires > this.now()) return cached.segments;
    const segments = await withDeadline(async phaseSignal => {
      const prefix = createHash('sha256').update(videoId).digest('hex').slice(0, 4);
      const url = new URL(`https://sponsor.ajay.app/api/skipSegments/${prefix}`);
      url.search = new URLSearchParams({categories: JSON.stringify(['sponsor']), actionTypes: JSON.stringify(['skip']), service: 'YouTube'});
      const response = await this.fetch(url, {signal: phaseSignal});
      if (response.status === 404) return [];
      if (!response.ok) throw new Error('SponsorBlock request failed.');
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error('Invalid SponsorBlock response.');
      const match = data.find(entry => entry?.videoID === videoId);
      if (match && !Array.isArray(match.segments)) throw new Error('Invalid SponsorBlock segments.');
      return match?.segments || [];
    }, this.timeoutMs, {signal, code: 'SPONSORBLOCK_TIMEOUT'});
    this.cache.delete(videoId);
    this.cache.set(videoId, {segments, expires: this.now() + this.cacheTtlMs});
    while (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
    return segments;
  }
}
