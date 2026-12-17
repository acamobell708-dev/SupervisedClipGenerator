import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { PreparedClipStore } from '../src/services/preparedClipStore.js';
import { createApp } from '../src/app.js';
import { fetchClipBlob } from '../src/client/batchDownloads.js';

test('expired recovery files stay alive during an active transfer and clean up after release', async () => {
  let cleaned = 0;
  const store = new PreparedClipStore({ttlMs: 10000});
  const token = await store.add({cleanup: async () => {cleaned++;}});
  const lease = store.acquire(token);
  await store.retire(token);
  assert.equal(cleaned, 0);
  assert.throws(() => store.acquire(token), {code: 'PREPARED_CLIP_EXPIRED'});
  await lease.release();
  await lease.release();
  assert.equal(cleaned, 1);
});

test('bounded store evicts old inactive files and refuses to evict an active download', async () => {
  let cleaned = 0;
  const store = new PreparedClipStore({limit: 1});
  const first = await store.add({cleanup: async () => {cleaned++;}});
  const second = await store.add({cleanup: async () => {cleaned++;}});
  assert.equal(cleaned, 1);
  assert.throws(() => store.acquire(first), {code: 'PREPARED_CLIP_EXPIRED'});
  const lease = store.acquire(second);
  await assert.rejects(store.add({}), {code: 'DOWNLOAD_BUSY'});
  await lease.release();
  await store.close();
  assert.equal(cleaned, 2);
});

test('client offers a safe recovery URL when response body reading fails', async t => {
  const url = '/api/clips/prepared/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.headers['X-Clip-Recovery'], 'true');
    return {ok: true, headers: new Headers({'X-Clip-Recovery-URL': url}), blob: async () => {throw new TypeError('Failed to fetch');}};
  });
  await assert.rejects(fetchClipBlob('M7lc1UVf-VE', {startSeconds: 0, endSeconds: 25}, undefined, {recovery: true}), error => {
    assert.equal(error.downloadUrl, url);
    assert.match(error.message, /direct download link/);
    return true;
  });
});

test('native recovery route serves the prepared MP4 without rendering again', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'prepared-recovery-test-'));
  const filePath = path.join(root, 'clip.mp4');
  const bytes = Buffer.alloc(1024 * 1024, 17);
  await writeFile(filePath, bytes);
  let preparations = 0, cleanups = 0;
  const app = createApp({config: {}, downloadService: {prepare: async () => {
    preparations++;
    return {filePath, filename: 'clip.mp4', cleanup: async () => {cleanups++; await unlink(filePath);}};
  }}});
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
    await app.locals.preparedClips.close();
    await rmdir(root);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${base}/api/clips/download`, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Clip-Recovery': 'true'}, body: JSON.stringify({videoId: 'M7lc1UVf-VE', startSeconds: 0, endSeconds: 25})});
  const recovery = response.headers.get('X-Clip-Recovery-URL');
  assert.match(recovery, /^\/api\/clips\/prepared\//);
  await response.arrayBuffer();
  assert.equal(cleanups, 0);
  for (let i = 0; i < 2; i++) {
    const native = await fetch(base + recovery);
    assert.equal(native.status, 200);
    assert.match(native.headers.get('content-disposition'), /attachment.*clip.mp4/);
    assert.deepEqual(Buffer.from(await native.arrayBuffer()), bytes);
  }
  assert.equal(preparations, 1);
  assert.equal((await fetch(base + '/api/clips/prepared/unknown')).status, 410);
  await app.locals.preparedClips.close();
  assert.equal(cleanups, 1);
});
