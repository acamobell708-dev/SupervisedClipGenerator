import React from 'react';
import { KeywordSearchForm } from './KeywordSearchForm.jsx';

import { VIDEO_CATEGORIES } from '../domain/videoCategories.js';

export function VideoDiscovery() {
  return <section className="video-discovery" aria-labelledby="discovery-title">
    <div className="discovery-heading">
      <div><div className="overline">VIDEO DISCOVERY</div><h2 id="discovery-title">Find your next source of clips.</h2><p>Browse video categories or search by topic.</p></div>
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

    <section className="discovery-popular" aria-labelledby="popular-title">
      <div className="overline">SEARCH BY TOPIC</div><h3 id="popular-title">Find the most popular videos</h3><p>Start with a topic, creator or keyword to explore.</p>
      <KeywordSearchForm/>
    </section>
  </section>;
}
