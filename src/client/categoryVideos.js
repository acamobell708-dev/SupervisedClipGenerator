export async function fetchCategoryVideos(categoryId, days, {signal, fetchImpl = fetch} = {}) {
  const response = await fetchImpl(`/api/discovery/categories/${encodeURIComponent(categoryId)}?${new URLSearchParams({days})}`, {signal});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to load category videos.');
  return data;
}

// Each navigation owns its request. A late response cannot replace a newer page.
export function loadCategoryVideos(categoryId, days, onState, fetchImpl) {
  const controller = new AbortController();
  onState({loading: true, error: '', data: null});
  const done = fetchCategoryVideos(categoryId, days, {signal: controller.signal, fetchImpl}).then(
    data => {if (!controller.signal.aborted) onState({loading: false, error: '', data});},
    error => {if (!controller.signal.aborted) onState({loading: false, error: error.message, data: null});},
  );
  return {cancel: () => controller.abort(), done};
}
