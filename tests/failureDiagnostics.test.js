import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SmartEndingService } from '../src/services/smartEndingService.js';
import { createApp } from '../src/app.js';
import { AppError } from '../src/utils/AppError.js';
import { errorDiagnostic } from '../src/utils/errorDiagnostic.js';

test('speech fallback records the original failed stage even after successful temporary cleanup', async t => {
  const cacheRoot = await mkdtemp(path.join(tmpdir(), 'diagnostics-test-'));
  t.after(() => rmdir(cacheRoot));
  const logs = [];
  const service = new SmartEndingService({cacheRoot, logger: entry => logs.push(entry),
    audioService: {acquire: async () => ({filePath: 'unused', startSeconds: 10, cached: false})},
    subtitleService: {model: 'base', language: 'en', transcribe: async () => {throw new AppError('Speech model unavailable.', 503, 'TRANSCRIPTION_FAILED');}},
  });
  const result = {video: {id: 'M7lc1UVf-VE', durationSeconds: 90}, timestampComments: [], clips: [{id: 'replay-1', startSeconds: 0, endSeconds: 18,
    smartEnding: {originalEndSeconds: 25, endSeconds: 18, minimumEndSeconds: 15, analysisEndSeconds: 30}}]};
  await service.register(result);
  const response = await service.refineToken(result.clips[0].refinementToken);
  assert.equal(response.clip.smartEnding.status, 'estimated');
  const failure = logs.find(log => log.event === 'ending_check_failed');
  assert.equal(failure.stage, 'transcription');
  assert.equal(failure.code, 'TRANSCRIPTION_FAILED');
  assert.equal(failure.videoId, 'M7lc1UVf-VE');
});

test('download preparation failures record stage and source while preserving API errors', async t => {
  const logs = [];
  const app = createApp({config: {}, logger: entry => logs.push(entry), downloadService: {
    prepare: async () => {throw new AppError('Speech model unavailable.', 503, 'TRANSCRIPTION_FAILED');},
  }});
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/clips/download`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({videoId: 'M7lc1UVf-VE', startSeconds: 10, endSeconds: 30}),
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'TRANSCRIPTION_FAILED');
  assert.deepEqual(logs.map(log => log.event), ['download_started', 'download_failed']);
  assert.equal(logs[1].stage, 'preparation');
  assert.equal(logs[1].startSeconds, 10);
  assert.equal(logs[1].code, 'TRANSCRIPTION_FAILED');
  assert.doesNotMatch(errorDiagnostic(new Error('private upstream body')).message, /private/);
  assert.doesNotMatch(errorDiagnostic(new AppError('Failed https://example.com?key=secret')).message, /secret/);
});
