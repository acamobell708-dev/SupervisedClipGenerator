import React from 'react';
import { VIDEO_PERIODS } from '../domain/videoCategories.js';
import { keywordSearchHash, MAX_SEARCH_LENGTH } from '../domain/videoSearch.js';

export function KeywordSearchForm({query = '', days = 7} = {}) {
  return <form className="discovery-topic-search" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    try {window.location.hash = keywordSearchHash(fields.get('q'), fields.get('days'));}
    catch (error) {form.elements.q.setCustomValidity(error.message); form.elements.q.reportValidity();}
  }}>
    <div className="search-field"><span className="link-symbol" aria-hidden="true">⌕</span><input name="q" type="text" aria-label="Topic, creator or keyword" placeholder="e.g. science podcasts, gaming, football…" defaultValue={query} required maxLength={MAX_SEARCH_LENGTH} onInput={event => event.currentTarget.setCustomValidity('')}/></div>
    <label className="category-period">Upload period<select name="days" defaultValue={days}>{VIDEO_PERIODS.map(period => <option key={period.days} value={period.days}>{period.label}</option>)}</select></label>
    <button className="primary-button" type="submit">Find popular videos <span aria-hidden="true">→</span></button>
  </form>;
}
