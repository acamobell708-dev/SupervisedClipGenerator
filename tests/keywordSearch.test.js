import test from 'node:test';
import assert from 'node:assert/strict';
import { validateKeyword, keywordSearchHash, searchFromHash, sortDiscoveryVideos } from '../src/domain/videoSearch.js';
import { VideoDiscoveryService } from '../src/services/videoDiscoveryService.js';
import { CategoryVideosService } from '../src/services/categoryVideosService.js';
import { loadKeywordVideos } from '../src/client/keywordVideos.js';

const now = Date.parse('2026-12-15T12:00:00Z');
const video = (id, extra = {}) => ({id, snippet: {title: 'Test', defaultAudioLanguage: 'en', publishedAt: '2026-12-14T12:00:00Z'}, statistics: {viewCount: '2400'}, contentDetails: {duration: 'PT10M'}, ...extra});
const json = items => ({ok: true, json: async () => ({items})});

test('keyword validation normalizes whitespace, bounds input and round-trips special characters through navigation', () => {
  assert.equal(validateKeyword('  science   podcasts  '), 'science podcasts');
  assert.equal(validateKeyword('x'.repeat(100)).length, 100);
  for (const value of [undefined, null, [], {}, '', '    ', 'x'.repeat(101), 'line\nbreak', 'nul\0character']) {
    assert.throws(() => validateKeyword(value), {code: 'INVALID_SEARCH'});
  }
  const query = 'cats & dogs + "science" / café';
  assert.deepEqual(searchFromHash(keywordSearchHash(query, 30)), {query, days: 30});
  for (const hash of ['#/', '#/search?q=', '#/search?q=dogs&days=8', '#/search?q=one&q=two', '#/search?q=dogs&extra=yes']) assert.equal(searchFromHash(hash), null);
});

test('result sorting does not mutate data and supports views and average views per hour', () => {
  const videos = [{id: 'a', views: 100, viewsPerHour: 50}, {id: 'b', views: 500, viewsPerHour: 10}];
  assert.deepEqual(sortDiscoveryVideos(videos, 'views').map(v => v.id), ['b', 'a']);
  assert.deepEqual(sortDiscoveryVideos(videos).map(v => v.id), ['a', 'b']);
  assert.deepEqual(videos.map(v => v.id), ['a', 'b']);
});

test('keyword and category discovery share fetching, filters and isolated bounded cache entries', async () => {
  let clock = now;
  const calls = [];
  const discovery = new VideoDiscoveryService({apiKey: 'secret', now: () => clock, fetchImpl: async url => {
    calls.push(url);
    return url.pathname.endsWith('/search') ? json(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'].map(videoId => ({id: {videoId}})))
      : json([video('aaaaaaaaaaa'), video('bbbbbbbbbbb', {contentDetails: {duration: 'PT3M'}}), video('ccccccccccc', {snippet: {defaultAudioLanguage: 'fr', publishedAt: '2026-12-14T12:00:00Z'}})]);
  }});
  assert.equal(calls.length, 0);
  const result = await discovery.search('  science   podcast ', '7');
  assert.equal(result.query, 'science podcast');
  assert.deepEqual(result.videos.map(v => v.id), ['aaaaaaaaaaa']);
  assert.equal(calls[0].searchParams.get('q'), 'science podcast');
  assert.equal(calls[0].searchParams.get('order'), 'viewCount');
  assert.equal(calls[0].searchParams.get('publishedAfter'), '2026-12-08T12:00:00.000Z');
  assert.equal(calls[1].searchParams.get('part'), 'snippet,statistics,contentDetails');
  result.videos.length = 0;
  assert.equal((await discovery.search('science podcast', '7')).videos.length, 1);
  assert.equal(calls.length, 2);
  const categories = new CategoryVideosService({discoveryService: discovery});
  await categories.list('gaming', '7');
  assert.equal(calls[2].searchParams.get('videoCategoryId'), '20');
  await discovery.search('science podcast', '1');
  assert.equal(calls.length, 6);
  clock += 300001;
  await discovery.search('science podcast', '7');
  assert.equal(calls.length, 8);
  assert.doesNotMatch(JSON.stringify(await discovery.search('science podcast', '7')), /secret/);
});

test('invalid keywords and periods fail before fetching, missing keys and upstream failures remain actionable', async () => {
  const missing = new VideoDiscoveryService({fetchImpl: () => assert.fail('No fetch expected')});
  await assert.rejects(missing.search(' ', '7'), {code: 'INVALID_SEARCH'});
  await assert.rejects(missing.search('science', '8'), {code: 'INVALID_PERIOD'});
  await assert.rejects(missing.search('science', '7'), {code: 'YOUTUBE_API_KEY_MISSING'});
  let count = 0;
  const failing = new VideoDiscoveryService({apiKey: 'key', fetchImpl: async () => {count++; return {ok: false, status: 403};}});
  for (let i = 0; i < 2; i++) await assert.rejects(failing.search('science', '7'), {code: 'YOUTUBE_DISCOVERY_UNAVAILABLE'});
  assert.equal(count, 2);
});

test('keyword loader encodes input, cancels abandoned searches, rejects stale results and supports retries', async () => {
  const states = [];
  let finish, signal;
  const pending = loadKeywordVideos('cats & dogs', 7, state => states.push(state), async (url, options) => {
    assert.equal(url, '/api/discovery/search?q=cats+%26+dogs&days=7');
    signal = options.signal;
    return new Promise(resolve => {finish = resolve;});
  });
  pending.cancel();
  finish({ok: true, json: async () => ({videos: ['old result']})});
  await pending.done;
  assert.equal(signal.aborted, true);
  assert.equal(states.length, 1);
  const failed = loadKeywordVideos('new', 1, state => states.push(state), async () => ({ok: false, json: async () => ({error: 'Quota exceeded'})}));
  await failed.done;
  assert.equal(states.at(-1).error, 'Quota exceeded');
  const retry = loadKeywordVideos('new', 1, state => states.push(state), async () => ({ok: true, json: async () => ({videos: []})}));
  await retry.done;
  assert.deepEqual(states.at(-1), {loading: false, error: '', data: {videos: []}});
});

test('cancelled upstream discovery is not cached', async () => {
  let count = 0;
  const controller = new AbortController();
  const service = new VideoDiscoveryService({apiKey: 'key', fetchImpl: async (_url, {signal}) => {
    count++;
    if (count === 1) return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
    return json([]);
  }});
  const pending = service.search('science', '7', {signal: controller.signal});
  controller.abort();
  await assert.rejects(pending);
  assert.deepEqual((await service.search('science', '7')).videos, []);
  assert.equal(count, 2);
});
