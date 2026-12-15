import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { ClipDiscoveryService } from '../src/services/clipDiscoveryService.js';
import { SponsorBlockClient } from '../src/services/sponsorBlockClient.js';
import { SmartEndingService } from '../src/services/smartEndingService.js';
import { overlapsExcludedRange } from '../src/domain/clipExclusions.js';

const id = 'M7lc1UVf-VE';
const ytDlpClient = {getVideo: async () => ({duration: 400, heatmap: Array.from({length: 400}, (_, i) => ({start_time: i, end_time: i + 1, value: i >= 100 && i < 150 ? 1 : .1}))}), getTopComments: async () => []};

test('analysis HTTP endpoint filters sponsors before choosing five and exposes filter status', async t => {
  let lookups = 0;
  const sponsorBlockClient = new SponsorBlockClient({fetchImpl: async () => {
    lookups++;
    return {ok: true, json: async () => [{videoID: id, segments: [{category: 'sponsor', actionType: 'skip', segment: [100, 150], videoDuration: 400}]}]};
  }});
  const service = new ClipDiscoveryService({ytDlpClient, sponsorBlockClient});
  t.after(() => service.close());
  const server = createApp({config: {}, service}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  assert.equal(lookups, 0);
  for (const smartEnding of [false, true]) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/analyse`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({url: `https://youtu.be/${id}`, smartEnding})});
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.sponsorFilter.state, 'applied');
    assert.deepEqual(result.sponsorFilter.excludedRanges, [{start: 100, end: 160}]);
    assert.equal(result.clips.length, 5);
    assert.ok(result.clips.every(clip => !overlapsExcludedRange(clip.startSeconds, clip.endSeconds, result.sponsorFilter.excludedRanges)));
  }
  assert.equal(lookups, 1);
});

test('missing, stale and unavailable SponsorBlock data retain replay discovery with honest statuses', async t => {
  for (const [getSegments, state] of [
    [async () => [], 'not-found'],
    [async () => [{category: 'sponsor', actionType: 'skip', segment: [100, 150], videoDuration: 600}], 'unusable'],
    [async () => {throw new Error('offline');}, 'unavailable'],
  ]) {
    const service = new ClipDiscoveryService({ytDlpClient, sponsorBlockClient: {getSegments}});
    t.after(() => service.close());
    const result = await service.analyse(id);
    assert.equal(result.sponsorFilter.state, state);
    assert.equal(result.clips.length, 5);
    if (state !== 'not-found') assert.ok(result.warnings.some(warning => /SponsorBlock/.test(warning)));
  }
});

test('speech refinement bounds and cache keys respect the next sponsor exclusion', async t => {
  const cacheRoot = await mkdtemp(path.join(tmpdir(), 'sponsor-ending-test-'));
  t.after(() => rmdir(cacheRoot));
  const service = new SmartEndingService({cacheRoot, subtitleService: {model: 'test', language: 'en'}});
  const result = {video: {id, durationSeconds: 120}, sponsorFilter: {excludedRanges: [{start: 20, end: 50}]}, timestampComments: [],
    clips: [{id: 'replay-1', startSeconds: 0, endSeconds: 18, smartEnding: {endSeconds: 18, originalEndSeconds: 25, analysisEndSeconds: 30, minimumEndSeconds: 15}}]};
  await service.register(result);
  const context = service.contexts.get(result.clips[0].refinementToken);
  assert.equal(context.maximumEndSeconds, 20);
  assert.notEqual(context.key, service.key(id, context.clip, 30));
});

test('exclusions may leave zero replay clips without misreporting the heatmap as missing', async t => {
  const service = new ClipDiscoveryService({ytDlpClient, sponsorBlockClient: {getSegments: async () => [
    {category: 'sponsor', actionType: 'skip', segment: [0, 400]},
  ]}});
  t.after(() => service.close());
  const result = await service.analyse(id, {smartEnding: true});
  assert.deepEqual(result.clips, []);
  assert.equal(result.sources.replay, 'public-most-replayed-heatmap-via-yt-dlp');
  assert.ok(result.warnings.some(warning => warning.includes('after sponsor exclusions')));
});
