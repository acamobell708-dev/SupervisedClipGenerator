import React, { useEffect, useState } from 'react';
import { CATEGORY_MIN_DURATION_LABEL } from '../domain/videoDuration.js';
import { VIDEO_PERIODS } from '../domain/videoCategories.js';
import { loadCategoryVideos } from './categoryVideos.js';
import { clipWorkspaceHash } from './clipNavigation.js';

const number = value => new Intl.NumberFormat('en-GB').format(value);
const date = value => new Date(value).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});

export function CategoryVideoTable({videos, sort = 'viewsPerHour'}) {
  if (!videos.length) return <p className="category-empty" role="status">No videos found longer than {CATEGORY_MIN_DURATION_LABEL} with English audio metadata for this period. Try a longer time period.</p>;
  return <div className="category-table-scroll" role="region" aria-label="Trending category videos" tabIndex={0}>
    <table className="category-table"><caption>Recent uploads ranked by {sort === 'views' ? 'total views' : 'estimated average views per hour'}</caption>
      <thead><tr><th scope="col">Rank</th><th scope="col">Video</th><th scope="col">Channel</th><th scope="col">Uploaded (UTC)</th><th scope="col">Views</th><th scope="col">Avg. views / hour</th></tr></thead>
      <tbody>{videos.map((video, index) => <tr key={video.id}><td>{index + 1}</td><td><a href={clipWorkspaceHash(video.id)}>{video.title} →</a></td><td>{video.channel}</td><td><time dateTime={video.publishedAt}>{date(video.publishedAt)}</time></td><td>{number(video.views)}</td><td>{number(video.viewsPerHour)}</td></tr>)}</tbody>
    </table>
  </div>;
}

export function CategoryPage({category}) {
  const [days, setDays] = useState(7);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({loading: true, error: '', data: null});
  useEffect(() => {
    const request = loadCategoryVideos(category.id, days, setState);
    return request.cancel;
  }, [category.id, days, attempt]);

  return <section className="category-page" aria-labelledby="category-page-title">
    <a className="demo-link" href="#/">← Back to discovery</a>
    <div className="category-page-heading"><div><div className="overline">CATEGORY DISCOVERY</div><h1 id="category-page-title">Trending in {category.name}</h1><p>Explore popular recent uploads marked as English audio on YouTube.</p></div>
      <label className="category-period">Upload period<select value={days} onChange={event => setDays(Number(event.target.value))}>{VIDEO_PERIODS.map(period => <option key={period.days} value={period.days}>{period.label}</option>)}</select></label>
    </div>
    <p className="category-ranking-note">Videos longer than {CATEGORY_MIN_DURATION_LABEL} only. English audio only, based on YouTube metadata. Videos without an audio-language tag are excluded; the audio itself is not verified. Trending estimate: average views per hour since upload, among up to 50 popular search results. This does not measure recent view growth. Videos less than an hour old use a one-hour minimum.{category.id === 'podcasts' ? ' Podcasts are matched using the keyword “podcast”.' : category.id === 'lifestyle' ? ' Lifestyle uses YouTube’s Howto & Style category.' : ''}</p>
    {state.loading && <p className="category-empty" role="status">Loading {category.name.toLowerCase()} videos…</p>}
    {state.error && <div className="error-banner" role="alert">{state.error} <button className="demo-link" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
    {state.data && <><p className="category-updated">{state.data.videos.length} videos · Updated {date(state.data.fetchedAt)} · YouTube</p><CategoryVideoTable videos={state.data.videos}/></>}
  </section>;
}
