export const SPONSOR_END_BUFFER_SECONDS = 10;

export function overlapsExcludedRange(start, end, ranges = []) {
  return ranges.some(range => start < range.end && end > range.start);
}

export function nextExcludedStart(start, ranges = []) {
  return Math.min(Infinity, ...ranges.filter(range => range.start >= start).map(range => range.start));
}

// Normalize crowdsourced timestamps once, then reuse ordinary time ranges in ranking/refinement.
export function sponsorExclusions(segments, durationSeconds) {
  const ranges = [];
  for (const entry of segments) {
    if (entry?.category !== 'sponsor' || entry.actionType !== 'skip') continue;
    const [start, end] = Array.isArray(entry.segment) ? entry.segment : [];
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start >= durationSeconds || end > durationSeconds + 1 ||
      (entry.videoDuration > 0 && Math.abs(entry.videoDuration - durationSeconds) > 2)) continue;
    ranges.push({start, end: Math.min(durationSeconds, end + SPONSOR_END_BUFFER_SECONDS)});
  }
  ranges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({...range});
  }
  return merged;
}
