import { findVideoCategory } from '../domain/videoCategories.js';
import { validateDiscoveryPeriod } from '../domain/videoSearch.js';
import { AppError } from '../utils/AppError.js';
import { VideoDiscoveryService } from './videoDiscoveryService.js';

export { rankDiscoveryVideos as rankCategoryVideos } from './videoDiscoveryService.js';

export function validateCategoryRequest(categoryId, days = '7') {
  const category = findVideoCategory(categoryId);
  if (!category) throw new AppError('Unknown video category.', 400, 'INVALID_CATEGORY');
  return {category, days: validateDiscoveryPeriod(days)};
}

export class CategoryVideosService {
  constructor({discoveryService, ...options} = {}) {
    this.discovery = discoveryService || new VideoDiscoveryService(options);
  }
  async list(categoryId, period, options) {
    const {category, days} = validateCategoryRequest(categoryId, period);
    return this.discovery.discover({category}, days, options);
  }
}
