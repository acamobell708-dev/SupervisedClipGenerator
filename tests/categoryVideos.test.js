import test from 'node:test';
import assert from 'node:assert/strict';
import { VIDEO_CATEGORIES, categoryFromHash } from '../src/domain/videoCategories.js';
import { CategoryVideosService, rankCategoryVideos, validateCategoryRequest } from '../src/services/categoryVideosService.js';
import { loadCategoryVideos } from '../src/client/categoryVideos.js';

const now = Date.parse('2026-12-15T12:00:00Z');
const video = (id, hours, views) => ({id, snippet: {title: id, channelTitle: 'Channel', defaultAudioLanguage: 'en', publishedAt: new Date(now - hours * 3600000).toISOString()}, statistics: {viewCount: String(views)}, contentDetails: {duration: 'PT10M'}});
const json = items => ({ok: true, json: async () => ({items})});

test('category and period validation accepts only configured selections', () => {
  for (const category of VIDEO_CATEGORIES) assert.equal(validateCategoryRequest(category.id).days, 7);
  for (const days of ['1', '7', '30']) assert.equal(validateCategoryRequest('gaming', days).days, Number(days));
  for (const days of ['0', '8', '07', '1.0', '', ['7'], {}, 7]) assert.throws(() => validateCategoryRequest('gaming', days), {code: 'INVALID_PERIOD'});
  assert.throws(() => validateCategoryRequest('unknown'), {code: 'INVALID_CATEGORY'});
  assert.equal(categoryFromHash('#/categories/music').id, 'music');
  for (const hash of ['', '#/', '#/categories/unknown', '#/categories/music/extra']) assert.equal(categoryFromHash(hash), null);
});

test('ranking filters unavailable statistics, out-of-period uploads and active live streams', () => {
  const items = [video('aaaaaaaaaaa', 10, 1000), video('bbbbbbbbbbb', 2, 800), video('ccccccccccc', .1, 20),
    video('ddddddddddd', 200, 99999), video('eeeeeeeeeee', -1, 1000), video('invalid', 1, 10),
    {...video('fffffffffff', 1, 100), statistics: {}}, video('ggggggggggg', 1, -1),
    {...video('hhhhhhhhhhh', 1, 5000), snippet: {...video('hhhhhhhhhhh', 1, 5000).snippet, liveBroadcastContent: 'live'}}];
  const ranked = rankCategoryVideos(items, {now, since: now - 7 * 86400000});
  assert.deepEqual(ranked.map(item => item.id), ['bbbbbbbbbbb', 'aaaaaaaaaaa', 'ccccccccccc']);
  assert.deepEqual(ranked.map(item => item.viewsPerHour), [400, 100, 20]);
  assert.equal(ranked[0].url, 'https://www.youtube.com/watch?v=bbbbbbbbbbb');
});

test('service remains idle until requested, uses category/date search and hydrates statistics', async () => {
  const calls = [];
  const service = new CategoryVideosService({apiKey: 'secret', now: () => now, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.ok(options.signal);
    return url.pathname.endsWith('/search') ? json([{id: {videoId: 'aaaaaaaaaaa'}}, {id: {videoId: 'aaaaaaaaaaa'}}, {id: {videoId: 'bad'}}]) : json([video('aaaaaaaaaaa', 3, 900)]);
  }});
  assert.equal(calls.length, 0);
  const data = await service.list('gaming', '7');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get('videoCategoryId'), '20');
  assert.equal(calls[0].searchParams.get('order'), 'viewCount');
  assert.equal(calls[0].searchParams.get('relevanceLanguage'), 'en');
  assert.equal(data.audioLanguage, 'en');
  assert.equal(calls[0].searchParams.get('publishedAfter'), '2026-12-08T12:00:00.000Z');
  assert.equal(calls[0].searchParams.get('publishedBefore'), '2026-12-15T12:00:00.000Z');
  assert.equal(calls[1].searchParams.get('id'), 'aaaaaaaaaaa');
  assert.equal(calls[1].searchParams.get('part'), 'snippet,statistics,contentDetails');
  assert.equal(data.videos[0].viewsPerHour, 300);
  assert.doesNotMatch(JSON.stringify(data), /secret/);
});

test('every category uses its defined mapping and all periods use rolling UTC cutoffs', async () => {
  for (const category of VIDEO_CATEGORIES) for (const days of ['1', '7', '30']) {
    const calls = [];
    const service = new CategoryVideosService({apiKey: 'key', now: () => now, fetchImpl: async url => {calls.push(url); return json([]);}});
    assert.deepEqual((await service.list(category.id, days)).videos, []);
    assert.equal(calls.length, 1); // Empty search does not trigger a details request.
    assert.equal(calls[0].searchParams.get('videoCategoryId'), category.youtubeCategoryId || null);
    assert.equal(calls[0].searchParams.get('q'), category.query || null);
    assert.equal(Date.parse(calls[0].searchParams.get('publishedAfter')), now - Number(days) * 86400000);
  }
});

test('missing key, invalid inputs, quota, network and malformed responses are actionable and redact upstream secrets', async () => {
  const missing = new CategoryVideosService({fetchImpl: () => assert.fail('must not fetch')});
  await assert.rejects(missing.list('gaming', '7'), {code: 'YOUTUBE_API_KEY_MISSING'});
  await assert.rejects(missing.list('nope', '7'), {code: 'INVALID_CATEGORY'});
  for (const fetchImpl of [async () => ({ok: false, status: 403}), async () => {throw new Error('secret URL');}, async () => ({ok: true, json: async () => ({})})]) {
    await assert.rejects(new CategoryVideosService({apiKey: 'secret', fetchImpl}).list('gaming', '7'), error => {
      assert.equal(error.code, 'YOUTUBE_DISCOVERY_UNAVAILABLE');
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  }
});

test('client loader cancels abandoned requests, suppresses late results and exposes retryable failures', async () => {
  let resolve;
  let signal;
  const states = [];
  const old = loadCategoryVideos('gaming', 7, state => states.push(state), (_url, options) => {
    signal = options.signal;
    return new Promise(done => {resolve = done;});
  });
  assert.equal(states[0].loading, true);
  old.cancel();
  assert.equal(signal.aborted, true);
  resolve({ok: true, json: async () => ({videos: []})});
  await old.done;
  assert.equal(states.length, 1);
  const failure = loadCategoryVideos('music', 1, state => states.push(state), async () => ({ok: false, json: async () => ({error: 'Quota unavailable'})}));
  await failure.done;
  assert.equal(states.at(-1).error, 'Quota unavailable');
  const retry = loadCategoryVideos('music', 30, state => states.push(state), async url => {
    assert.equal(url, '/api/discovery/categories/music?days=30');
    return {ok: true, json: async () => ({videos: []})};
  });
  await retry.done;
  assert.deepEqual(states.at(-1), {loading: false, error: '', data: {videos: []}});
});


test('discovery excludes non-English and unknown audio even when titles are English', async () => {
  const languages = ['en', 'en-GB', 'en-US', 'EN-au', 'fr', 'hi', undefined, '', 'invalid_language'];
  const items = languages.map((language, index) => {
    const item = video(String(index).repeat(11), 2, 1000);
    item.snippet.defaultAudioLanguage = language;
    item.snippet.defaultLanguage = 'en';
    item.snippet.title = 'An English title';
    return item;
  });
  const service = new CategoryVideosService({apiKey: 'key', now: () => now, fetchImpl: async url => json(
    url.pathname.endsWith('/search') ? items.map(item => ({id: {videoId: item.id}})) : items,
  )});
  const result = await service.list('gaming', '7');
  assert.deepEqual(result.videos.map(item => item.id).sort(), items.slice(0, 4).map(item => item.id));
});


test('category discovery excludes videos up to ninety seconds and unknown durations before ranking', async () => {
  const durations = ['PT59S', 'PT1M', 'PT1M29S', 'PT1M30S', 'PT1M31S', 'PT3M', undefined, 'broken'];
  const items = durations.map((duration, index) => ({...video(String(index).repeat(11), 2, 1000), contentDetails: {duration}}));
  const service = new CategoryVideosService({apiKey: 'key', now: () => now, fetchImpl: async url => json(
    url.pathname.endsWith('/search') ? items.map(item => ({id: {videoId: item.id}})) : items,
  )});
  const result = await service.list('gaming', '7');
  assert.deepEqual(result.videos.map(item => item.id), ['44444444444', '55555555555']);
  assert.equal(result.minimumDurationSecondsExclusive, 90);
});
