import { loadDiscoveryRequest } from './categoryVideos.js';

export async function fetchKeywordVideos(query, days, {signal, fetchImpl = fetch} = {}) {
  const response = await fetchImpl(`/api/discovery/search?${new URLSearchParams({q: query, days})}`, {signal});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Unable to search videos.');
  return data;
}

export function loadKeywordVideos(query, days, onState, fetchImpl) {
  return loadDiscoveryRequest(signal => fetchKeywordVideos(query, days, {signal, fetchImpl}), onState);
}
