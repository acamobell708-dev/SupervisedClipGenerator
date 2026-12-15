import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { build } from 'esbuild';
import { createApp } from '../src/app.js';
import { CategoryVideosService } from '../src/services/categoryVideosService.js';
import { fetchCategoryVideos } from '../src/client/categoryVideos.js';
import { categoryFromHash } from '../src/domain/videoCategories.js';

const bundle = await build({stdin: {contents: "export {VideoDiscovery} from './src/client/VideoDiscovery.jsx'; export {CategoryVideoTable} from './src/client/CategoryPage.jsx';", resolveDir: process.cwd(), loader: 'js'}, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', write: false, logLevel: 'silent'});
const {VideoDiscovery, CategoryVideoTable} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
function elements(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
async function serve(t, categoryVideosService) {
  const app = createApp({service: {}, config: {}, categoryVideosService});
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  return `http://127.0.0.1:${server.address().port}`;
}

test('category selection → client fetch → HTTP route → YouTube service → ranked table, with no home prefetch', async t => {
  const upstream = [];
  const service = new CategoryVideosService({apiKey: 'private-key', now: () => Date.parse('2026-12-15T12:00:00Z'), fetchImpl: async url => {
    upstream.push(url);
    return {ok: true, json: async () => ({items: url.pathname.endsWith('/search') ? [{id: {videoId: 'aaaaaaaaaaa'}}, {id: {videoId: 'bbbbbbbbbbb'}}, {id: {videoId: 'ccccccccccc'}}] : [
      {id: 'aaaaaaaaaaa', snippet: {title: 'Gaming highlight', channelTitle: 'Test channel', defaultAudioLanguage: 'en-GB', publishedAt: '2026-12-14T12:00:00Z'}, statistics: {viewCount: '2400'}, contentDetails: {duration: 'PT10M'}},
      {id: 'bbbbbbbbbbb', snippet: {title: 'English title with French audio', defaultLanguage: 'en', defaultAudioLanguage: 'fr', publishedAt: '2026-12-14T12:00:00Z'}, statistics: {viewCount: '999999'}, contentDetails: {duration: 'PT10M'}},
      {id: 'ccccccccccc', snippet: {title: 'English Short', defaultAudioLanguage: 'en', publishedAt: '2026-12-14T12:00:00Z'}, statistics: {viewCount: '9999999'}, contentDetails: {duration: 'PT1M30S'}},
    ]})};
  }});
  const base = await serve(t, service);
  await fetch(base);
  const links = elements(VideoDiscovery()).filter(node => node.type === 'a' && node.props.href.startsWith('#/categories/'));
  assert.equal(links.length, 7);
  assert.equal(upstream.length, 0);
  const category = categoryFromHash(links[0].props.href);
  const data = await fetchCategoryVideos(category.id, 7, {fetchImpl: (url, options) => fetch(base + url, options)});
  assert.equal(upstream.length, 2);
  assert.equal(data.days, 7);
  assert.equal(data.videos.length, 1);
  assert.equal(data.audioLanguage, 'en');
  assert.equal(data.minimumDurationSecondsExclusive, 90);
  assert.equal(data.videos[0].viewsPerHour, 100);
  const nodes = elements(CategoryVideoTable(data));
  assert.equal(nodes.filter(node => node.type === 'th').length, 6);
  assert.ok(nodes.some(node => node.type === 'a' && node.props.href === '#/clips/aaaaaaaaaaa' && !node.props.target));
  assert.ok(nodes.some(node => node.type === 'time' && node.props.dateTime === '2026-12-14T12:00:00.000Z'));
  assert.match(JSON.stringify(CategoryVideoTable({videos: []})), /No videos found/);
});

test('HTTP validation rejects unknown categories and malformed periods without calling upstream', async t => {
  let calls = 0;
  const base = await serve(t, {list: () => {calls++; assert.fail('Invalid request reached service');}});
  for (const route of ['unknown?days=7', 'gaming?days=8', 'gaming?days[]=7', 'gaming?days=7&days=1']) {
    const response = await fetch(`${base}/api/discovery/categories/${route}`);
    assert.equal(response.status, 400);
  }
  assert.equal(calls, 0);
});

test('HTTP missing key and upstream failures return safe actionable JSON with no-store on success', async t => {
  for (const [service, status, code] of [
    [new CategoryVideosService(), 503, 'YOUTUBE_API_KEY_MISSING'],
    [new CategoryVideosService({apiKey: 'secret', fetchImpl: async () => ({ok: false, status: 403})}), 502, 'YOUTUBE_DISCOVERY_UNAVAILABLE'],
  ]) {
    const base = await serve(t, service);
    const response = await fetch(`${base}/api/discovery/categories/gaming`);
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.code, code);
    assert.doesNotMatch(JSON.stringify(body), /secret/);
  }
  const base = await serve(t, {list: async (id, days, {signal}) => {
    assert.equal(id, 'music'); assert.equal(days, '30'); assert.equal(signal.aborted, false);
    return {videos: []};
  }});
  const response = await fetch(`${base}/api/discovery/categories/music?days=30`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
