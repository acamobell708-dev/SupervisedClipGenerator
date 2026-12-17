import React, { useEffect, useState } from 'react';
import { CATEGORY_MIN_DURATION_LABEL } from '../domain/videoDuration.js';
import { KeywordSearchForm } from './KeywordSearchForm.jsx';
import { CategoryVideoTable } from './CategoryPage.jsx';
import { loadKeywordVideos } from './keywordVideos.js';
import { sortDiscoveryVideos } from '../domain/videoSearch.js';

export function KeywordSearchPage({search}) {
  const [state, setState] = useState({loading: true, error: '', data: null});
  const [attempt, setAttempt] = useState(0);
  const [sort, setSort] = useState('views');
  useEffect(() => {
    const request = loadKeywordVideos(search.query, search.days, setState);
    return request.cancel;
  }, [search.query, search.days, attempt]);
  return <section className="category-page" aria-labelledby="keyword-title">
    <a className="demo-link" href="#/">← Back to discovery</a>
    <div className="category-page-heading"><div><div className="overline">KEYWORD SEARCH</div><h1 id="keyword-title">Videos for “{search.query}”</h1></div></div>
    <KeywordSearchForm key={`${search.query}:${search.days}`} query={search.query} days={search.days}/>
    <p className="category-ranking-note">English audio metadata and videos longer than {CATEGORY_MIN_DURATION_LABEL} only. Up to 50 popular search candidates; the period filters upload dates. Average views per hour estimates popularity since upload, not recent growth.</p>
    {state.loading && <p className="category-empty" role="status">Searching videos…</p>}
    {state.error && <div className="error-banner" role="alert">{state.error} <button className="demo-link" type="button" onClick={() => setAttempt(value => value + 1)}>Retry search</button></div>}
    {state.data && <>
      <div className="category-page-heading"><p className="category-updated">{state.data.videos.length} videos · YouTube · Results fetched {new Date(state.data.fetchedAt).toLocaleString('en-GB')}</p>
        <label className="category-period">Sort results<select value={sort} onChange={event => setSort(event.target.value)}><option value="views">Total views</option><option value="viewsPerHour">Average views per hour</option></select></label>
      </div>
      <CategoryVideoTable videos={sortDiscoveryVideos(state.data.videos, sort)} sort={sort}/>
    </>}
  </section>;
}
