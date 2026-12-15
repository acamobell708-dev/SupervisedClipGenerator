import React from 'react';

import { VIDEO_CATEGORIES } from '../domain/videoCategories.js';

const trends = [
  {title: 'Breakout conversations', detail: 'Podcasts & interviews', tone: 'purple', icon: '◎'},
  {title: 'Standout gaming moments', detail: 'Gaming & livestreams', tone: 'blue', icon: '◈'},
  {title: 'Highlights making waves', detail: 'Sports & entertainment', tone: 'orange', icon: '↗'},
];

export function VideoDiscovery() {
  return <section className="video-discovery" aria-labelledby="discovery-title">
    <div className="discovery-heading">
      <div><div className="overline">VIDEO DISCOVERY</div><h2 id="discovery-title">Find your next source of clips.</h2><p>Explore categories, discover trending videos and search for popular content.</p></div>
      <span className="discovery-coming-soon">Categories ready to explore</span>
    </div>

    <section className="discovery-block" aria-labelledby="categories-title">
      <div className="discovery-section-heading"><h3 id="categories-title">Browse categories</h3><span>Scroll to explore →</span></div>
      <div className="discovery-categories" tabIndex={0} role="region" aria-label="Video categories, scroll horizontally">
        {VIDEO_CATEGORIES.map(category => <a href={`#/categories/${category.id}`} className={`discovery-category discovery-tone-${category.tone}`} key={category.name}>
          <span className="discovery-category-icon" aria-hidden="true">{category.icon}</span><h4>{category.name}</h4><p>{category.detail}</p>
        </a>)}
      </div>
    </section>

    <section className="discovery-block" aria-labelledby="trending-title">
      <div className="discovery-section-heading"><h3 id="trending-title">Trending videos</h3><span>Preview collection</span></div>
      <div className="discovery-trends">
        {trends.map((trend, index) => <article className="discovery-trend" key={trend.title}>
          <div className={`discovery-trend-art discovery-tone-${trend.tone}`}><span className="discovery-sample-label">VIDEO PLACEHOLDER</span><span aria-hidden="true">{trend.icon}</span><span className="discovery-trend-number">0{index + 1}</span></div>
          <div className="discovery-trend-copy"><p>{trend.detail}</p><h4>{trend.title}</h4><span>Trending videos will appear here.</span></div>
        </article>)}
      </div>
    </section>

    <section className="discovery-popular" aria-labelledby="popular-title">
      <div className="overline">SEARCH BY TOPIC</div><h3 id="popular-title">Find the most popular videos</h3><p>Start with a topic, creator or keyword to explore.</p>
      <div className="discovery-topic-search"><div className="search-field"><span className="link-symbol" aria-hidden="true">⌕</span><input type="text" aria-label="Topic, creator or keyword" placeholder="e.g. science podcasts, gaming, football…" /></div><button className="primary-button" type="button" disabled>Find popular videos <span aria-hidden="true">→</span></button></div>
      <p className="discovery-search-note">Topic search is coming soon.</p>
    </section>
  </section>;
}
