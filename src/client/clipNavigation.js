export function clipWorkspaceHash(videoId) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) throw new Error('Invalid video ID.');
  return `#/clips/${videoId}`;
}

export function clipVideoFromHash(hash) {
  const id = /^#\/clips\/([A-Za-z0-9_-]{11})$/.exec(hash)?.[1];
  return id ? {id, url: `https://www.youtube.com/watch?v=${id}`} : null;
}
