export const CATEGORY_MIN_DURATION_SECONDS = 180;
export const CATEGORY_MIN_DURATION_LABEL = `${CATEGORY_MIN_DURATION_SECONDS / 60} minutes`;

export function parseVideoDuration(value) {
  if (typeof value !== 'string' || value.endsWith('T')) return null;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!match || !match.slice(1).some(part => part !== undefined)) return null;
  const seconds = Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 + Number(match[3] || 0) * 60 + Number(match[4] || 0);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

// Category recommendations use a duration cutoff; this does not classify videos as Shorts.
export function exceedsCategoryMinimumDuration(video) {
  const seconds = parseVideoDuration(video?.contentDetails?.duration);
  return seconds !== null && seconds > CATEGORY_MIN_DURATION_SECONDS;
}
