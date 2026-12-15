import React from 'react';

export function SponsorFilterStatus({filter}) {
  if (!filter) return null;
  const message = filter.state === 'applied'
    ? `Sponsor filtering applied to replay peaks · ${filter.excludedRanges.length} excluded range${filter.excludedRanges.length === 1 ? '' : 's'} · Includes ${filter.endBufferSeconds}s after sponsor endings.`
    : filter.state === 'not-found' ? 'No sponsor timestamps available. Replay peaks may still include sponsored content.'
      : 'Sponsor filtering unavailable for this video. Replay peaks have not been filtered.';
  return <p className="clip-list-hint" role="status">{message} Using <a href="https://sponsor.ajay.app/" target="_blank" rel="noopener noreferrer">SponsorBlock</a> community data.</p>;
}
