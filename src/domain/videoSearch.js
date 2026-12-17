import { VIDEO_PERIODS } from './videoCategories.js';
import { AppError } from '../utils/AppError.js';

export const MAX_SEARCH_LENGTH = 100;

export function validateKeyword(value) {
  if (typeof value !== 'string' || value.length > 500 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new AppError('Enter a keyword or topic of up to 100 characters.', 400, 'INVALID_SEARCH');
  }
  const query = value.trim().replace(/\s+/g, ' ');
  if (!query || query.length > MAX_SEARCH_LENGTH) throw new AppError('Enter a keyword or topic of up to 100 characters.', 400, 'INVALID_SEARCH');
  return query;
}

export function validateDiscoveryPeriod(days = '7') {
  if (typeof days !== 'string' || !VIDEO_PERIODS.some(period => String(period.days) === days)) {
    throw new AppError('Choose a period of 1, 7 or 30 days.', 400, 'INVALID_PERIOD');
  }
  return Number(days);
}

export function keywordSearchHash(query, days = '7') {
  return `#/search?${new URLSearchParams({q: validateKeyword(query), days: String(validateDiscoveryPeriod(String(days)))})}`;
}

export function searchFromHash(hash) {
  if (!hash.startsWith('#/search?')) return null;
  const params = new URLSearchParams(hash.slice('#/search?'.length));
  try {
    if ([...params.keys()].some(key => !['q', 'days'].includes(key)) || params.getAll('q').length !== 1 || params.getAll('days').length > 1) return null;
    return {query: validateKeyword(params.get('q')), days: validateDiscoveryPeriod(params.get('days') ?? undefined)};
  } catch {return null;}
}

export function sortDiscoveryVideos(videos, sort = 'viewsPerHour') {
  return [...videos].sort((a, b) => sort === 'views'
    ? b.views - a.views || b.viewsPerHour - a.viewsPerHour || a.id.localeCompare(b.id)
    : b.viewsPerHour - a.viewsPerHour || b.views - a.views || a.id.localeCompare(b.id));
}
