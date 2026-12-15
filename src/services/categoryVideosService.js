import { findVideoCategory, VIDEO_PERIODS } from '../domain/videoCategories.js';
import { AppError } from '../utils/AppError.js';
import { hasEnglishAudio } from '../domain/videoLanguage.js';
import { exceedsCategoryMinimumDuration, CATEGORY_MIN_DURATION_SECONDS } from '../domain/videoDuration.js';

const DAY_MS = 86400000;

export function validateCategoryRequest(categoryId, days = '7') {
  const category = findVideoCategory(categoryId);
  if (!category) throw new AppError('Unknown video category.', 400, 'INVALID_CATEGORY');
  if (typeof days !== 'string' || !VIDEO_PERIODS.some(period => String(period.days) === days)) {
    throw new AppError('Choose a period of 1, 7 or 30 days.', 400, 'INVALID_PERIOD');
  }
  return {category, days: Number(days)};
}

export function rankCategoryVideos(items, {since, now}) {
  return items.flatMap(item => {
    const publishedAt = Date.parse(item.snippet?.publishedAt);
    const views = Number(item.statistics?.viewCount);
    if (!/^[\w-]{11}$/.test(item.id || '') || !Number.isFinite(publishedAt) || publishedAt < since || publishedAt > now ||
        item.snippet?.liveBroadcastContent === 'live' || item.snippet?.liveBroadcastContent === 'upcoming' ||
        !Number.isSafeInteger(views) || views < 0) return [];
    return [{id: item.id, title: item.snippet.title || 'Untitled video', channel: item.snippet.channelTitle || 'Unknown channel',
      publishedAt: new Date(publishedAt).toISOString(), views,
      viewsPerHour: Math.round(views / Math.max(1, (now - publishedAt) / 3600000)),
      url: `https://www.youtube.com/watch?v=${item.id}`}];
  }).sort((a, b) => b.viewsPerHour - a.viewsPerHour || b.views - a.views || a.id.localeCompare(b.id));
}

export class CategoryVideosService {
  constructor({apiKey = '', fetchImpl = fetch, now = Date.now} = {}) {
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
    this.now = now;
  }

  async request(resource, params, signal) {
    const url = new URL(`https://www.googleapis.com/youtube/v3/${resource}`);
    url.search = new URLSearchParams({...params, key: this.apiKey});
    const response = await this.fetch(url, {signal});
    if (!response.ok) throw new AppError(response.status === 403 || response.status === 429
      ? 'YouTube discovery is unavailable. Check the API key and YouTube API quota.'
      : 'YouTube discovery request failed. Please try again.', 502, 'YOUTUBE_DISCOVERY_UNAVAILABLE');
    const data = await response.json();
    if (!Array.isArray(data.items)) throw new AppError('YouTube returned an invalid discovery response.', 502, 'YOUTUBE_DISCOVERY_UNAVAILABLE');
    return data.items;
  }

  async list(categoryId, period, {signal} = {}) {
    const {category, days} = validateCategoryRequest(categoryId, period);
    if (!this.apiKey) throw new AppError('Set YOUTUBE_API_KEY in .env and restart the app to browse category videos.', 503, 'YOUTUBE_API_KEY_MISSING');
    const now = this.now();
    const since = now - days * DAY_MS;
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
    try {
      const candidates = await this.request('search', {
        part: 'snippet', type: 'video', order: 'viewCount', maxResults: '50', relevanceLanguage: 'en',
        publishedAfter: new Date(since).toISOString(), publishedBefore: new Date(now).toISOString(),
        ...(category.youtubeCategoryId ? {videoCategoryId: category.youtubeCategoryId} : {q: category.query}),
      }, requestSignal);
      const ids = [...new Set(candidates.map(item => item.id?.videoId).filter(id => /^[\w-]{11}$/.test(id || '')))];
      const items = ids.length ? await this.request('videos', {part: 'snippet,statistics,contentDetails', id: ids.join(',')}, requestSignal) : [];
      return {category: category.id, days, fetchedAt: new Date(now).toISOString(), publishedAfter: new Date(since).toISOString(),
        ranking: 'average-views-per-hour', audioLanguage: 'en', minimumDurationSecondsExclusive: CATEGORY_MIN_DURATION_SECONDS,
        videos: rankCategoryVideos(items.filter(item => ids.includes(item.id) && hasEnglishAudio(item) && exceedsCategoryMinimumDuration(item)), {since, now})};
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof AppError) throw error;
      throw new AppError(requestSignal.aborted ? 'YouTube discovery timed out. Please try again.' : 'Unable to reach YouTube discovery. Please try again.',
        502, 'YOUTUBE_DISCOVERY_UNAVAILABLE');
    }
  }
}
