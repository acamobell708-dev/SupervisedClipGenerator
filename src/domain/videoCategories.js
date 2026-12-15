export const VIDEO_CATEGORIES = Object.freeze([
  {id: 'gaming', name: 'Gaming', youtubeCategoryId: '20', detail: 'Big plays & live reactions', icon: '◈', tone: 'purple'},
  {id: 'podcasts', name: 'Podcasts', query: 'podcast', detail: 'Conversations worth clipping', icon: '◎', tone: 'blue'},
  {id: 'comedy', name: 'Comedy', youtubeCategoryId: '23', detail: 'Stand-up & funny moments', icon: '☺', tone: 'orange'},
  {id: 'sports', name: 'Sports', youtubeCategoryId: '17', detail: 'Highlights & competition', icon: '↗', tone: 'green'},
  {id: 'technology', name: 'Technology', youtubeCategoryId: '28', detail: 'New ideas & discoveries', icon: '⌘', tone: 'blue'},
  {id: 'music', name: 'Music', youtubeCategoryId: '10', detail: 'Performances & sessions', icon: '♫', tone: 'purple'},
  {id: 'lifestyle', name: 'Lifestyle', youtubeCategoryId: '26', detail: 'Stories & everyday inspiration', icon: '✳', tone: 'orange'},
].map(Object.freeze));

export const VIDEO_PERIODS = Object.freeze([
  {days: 1, label: 'Last 24 hours'}, {days: 7, label: 'Last week'}, {days: 30, label: 'Last 30 days'},
]);

export function findVideoCategory(id) {
  return VIDEO_CATEGORIES.find(category => category.id === id);
}

export function categoryFromHash(hash) {
  return findVideoCategory(/^#\/categories\/([a-z]+)$/.exec(hash)?.[1]) || null;
}
