import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SponsorBlockClient } from '../src/services/sponsorBlockClient.js';
import { sponsorExclusions, overlapsExcludedRange } from '../src/domain/clipExclusions.js';
import { selectTopClips } from '../src/domain/heatmapRanker.js';

const id = 'M7lc1UVf-VE';
const segment = (start, end, extra = {}) => ({segment: [start, end], category: 'sponsor', actionType: 'skip', ...extra});

test('sponsor exclusions validate, clamp, pad endings and merge overlapping ranges', () => {
  assert.deepEqual(sponsorExclusions([
    segment(20, 35), segment(40, 50), segment(95, 100), segment(-1, 8), segment(7, 7), segment(10, Infinity),
    segment(10, 15, {category: 'intro'}), segment(10, 15, {actionType: 'full'}), segment(10, 15, {videoDuration: 200}),
    {category: 'sponsor', actionType: 'skip', segment: ['10', 15]}, null,
  ], 100), [{start: 20, end: 60}, {start: 95, end: 100}]);
  assert.equal(overlapsExcludedRange(0, 20, [{start: 20, end: 60}]), false);
  assert.equal(overlapsExcludedRange(60, 85, [{start: 20, end: 60}]), false);
  assert.equal(overlapsExcludedRange(59.999, 85, [{start: 20, end: 60}]), true);
});

test('ranking replaces excluded winners with the next five eligible windows, for fixed and smart endings', () => {
  const heatmap = Array.from({length: 400}, (_, i) => ({start_time: i, end_time: i + 1, value: i >= 100 && i < 150 ? 1 : .1}));
  const excludedRanges = sponsorExclusions([segment(100, 150)], 400);
  assert.ok(selectTopClips(heatmap, 400).some(clip => overlapsExcludedRange(clip.startSeconds, clip.endSeconds, excludedRanges)));
  for (const smartEnding of [false, true]) {
    const clips = selectTopClips(heatmap, 400, {excludedRanges, smartEnding});
    assert.equal(clips.length, 5);
    assert.deepEqual(clips.map(clip => clip.rank), [1, 2, 3, 4, 5]);
    assert.ok(clips.every(clip => !overlapsExcludedRange(clip.startSeconds, clip.endSeconds, excludedRanges)));
  }
  assert.deepEqual(selectTopClips(heatmap, 400, {excludedRanges: [{start: 0, end: 400}]}), []);
  assert.deepEqual(selectTopClips(heatmap, 400, {excludedRanges: []}), selectTopClips(heatmap, 400));
});

test('SponsorBlock uses a hash prefix, selects the exact video, caches success and expires entries', async () => {
  let calls = 0, now = 0;
  const client = new SponsorBlockClient({now: () => now, fetchImpl: async (url, {signal}) => {
    calls++;
    assert.ok(signal);
    assert.equal(url.pathname, `/api/skipSegments/${createHash('sha256').update(id).digest('hex').slice(0, 4)}`);
    assert.ok(!url.href.includes(id));
    assert.equal(url.searchParams.get('categories'), '["sponsor"]');
    assert.equal(url.searchParams.get('actionTypes'), '["skip"]');
    return {ok: true, json: async () => [{videoID: 'aaaaaaaaaaa', segments: [segment(0, 100)]}, {videoID: id, segments: [segment(20, 30)]}]};
  }});
  assert.equal(calls, 0);
  assert.deepEqual(await client.getSegments(id), [segment(20, 30)]);
  await client.getSegments(id);
  assert.equal(calls, 1);
  now = 300001;
  await client.getSegments(id);
  assert.equal(calls, 2);
});

test('no data is distinct from failures; failure responses are not cached', async () => {
  for (const response of [{status: 404}, {ok: true, json: async () => []}, {ok: true, json: async () => [{videoID: 'other', segments: []}]}]) {
    assert.deepEqual(await new SponsorBlockClient({fetchImpl: async () => response}).getSegments(id), []);
  }
  for (const response of [{status: 503}, {ok: true, json: async () => ({})}, {ok: true, json: async () => [{videoID: id, segments: null}]}]) {
    let calls = 0;
    const client = new SponsorBlockClient({fetchImpl: async () => {calls++; return response;}});
    await assert.rejects(client.getSegments(id));
    await assert.rejects(client.getSegments(id));
    assert.equal(calls, 2);
  }
});

test('SponsorBlock deadlines and caller cancellation abort the upstream request', async () => {
  let upstreamSignal;
  const client = new SponsorBlockClient({timeoutMs: 15, fetchImpl: async (_url, {signal}) => {upstreamSignal = signal; return new Promise(() => {});}});
  await assert.rejects(client.getSegments(id), {code: 'SPONSORBLOCK_TIMEOUT'});
  assert.equal(upstreamSignal.aborted, true);
  const controller = new AbortController();
  const pending = client.getSegments(id, {signal: controller.signal});
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending);
  assert.equal(upstreamSignal.aborted, true);
});
