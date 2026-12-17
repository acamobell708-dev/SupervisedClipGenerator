import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { build } from 'esbuild';
import { createApp } from '../src/app.js';
import { VideoDiscoveryService } from '../src/services/videoDiscoveryService.js';
import { fetchKeywordVideos } from '../src/client/keywordVideos.js';
import { keywordSearchHash, searchFromHash } from '../src/domain/videoSearch.js';
import { clipVideoFromHash } from '../src/client/clipNavigation.js';

const bundle = await build({stdin: {contents: "export {KeywordSearchForm} from './src/client/KeywordSearchForm.jsx'; export {CategoryVideoTable} from './src/client/CategoryPage.jsx';", resolveDir: process.cwd()}, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', write: false, logLevel: 'silent'});
const {KeywordSearchForm, CategoryVideoTable} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
function elements(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
async function serve(t, videoDiscoveryService) {
  const server = createApp({config: {}, service: {}, videoDiscoveryService}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  return `http://127.0.0.1:${server.address().port}`;
}

test('keyword submission → results endpoint → shared filters → table → clip workspace', async t => {
  let calls = 0;
  const discovery = new VideoDiscoveryService({apiKey: 'key', now: () => Date.parse('2026-12-15T12:00:00Z'), fetchImpl: async url => {
    calls++;
    if (url.pathname.endsWith('/search')) {
      assert.equal(url.searchParams.get('q'), 'science & technology');
      return {ok: true, json: async () => ({items: [{id: {videoId: 'aaaaaaaaaaa'}}]})};
    }
    return {ok: true, json: async () => ({items: [{id: 'aaaaaaaaaaa', snippet: {title: 'Science video', defaultAudioLanguage: 'en', publishedAt: '2026-12-14T12:00:00Z'}, statistics: {viewCount: '2400'}, contentDetails: {duration: 'PT10M'}}]})};
  }});
  const base = await serve(t, discovery);
  const form = KeywordSearchForm();
  const nodes = elements(form);
  assert.equal(form.type, 'form');
  assert.ok(nodes.some(node => node.type === 'button' && node.props.type === 'submit' && !node.props.disabled));
  assert.ok(nodes.some(node => node.type === 'input' && node.props.required && node.props.maxLength === 100));
  await fetch(base);
  assert.equal(calls, 0);
  const search = searchFromHash(keywordSearchHash('science & technology', 7));
  const data = await fetchKeywordVideos(search.query, search.days, {fetchImpl: (url, options) => fetch(base + url, options)});
  assert.equal(data.videos.length, 1);
  assert.equal(calls, 2);
  const table = elements(CategoryVideoTable({...data, sort: 'views'}));
  assert.ok(table.some(node => node.type === 'caption' && JSON.stringify(node.props.children).includes('total views')));
  const link = table.find(node => node.type === 'a');
  assert.equal(clipVideoFromHash(link.props.href).url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa');
  await fetchKeywordVideos(search.query, search.days, {fetchImpl: (url, options) => fetch(base + url, options)});
  assert.equal(calls, 2);
});

test('search HTTP validation rejects malformed input before service calls', async t => {
  const base = await serve(t, {search: () => assert.fail('Invalid request reached service')});
  for (const query of ['', 'q=', 'q=+++', 'q=one&q=two', 'q[]=one', 'q=test&days=8', 'q=test&days=7&days=1', `q=${'x'.repeat(101)}`, 'q=test&extra=1']) {
    const response = await fetch(`${base}/api/discovery/search?${query}`);
    assert.equal(response.status, 400, query);
  }
});

test('search HTTP distinguishes empty results, missing API key and upstream failures', async t => {
  for (const [service, status] of [
    [new VideoDiscoveryService(), 503],
    [new VideoDiscoveryService({apiKey: 'key', fetchImpl: async () => ({ok: false, status: 403})}), 502],
    [new VideoDiscoveryService({apiKey: 'key', fetchImpl: async () => ({ok: true, json: async () => ({items: []})})}), 200],
  ]) {
    const base = await serve(t, service);
    const response = await fetch(`${base}/api/discovery/search?q=science`);
    assert.equal(response.status, status);
    const data = await response.json();
    if (status === 200) {assert.deepEqual(data.videos, []); assert.equal(response.headers.get('cache-control'), 'no-store');}
    else assert.ok(data.error);
  }
});
