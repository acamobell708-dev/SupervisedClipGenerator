import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, writeFile, unlink, rmdir, open } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../src/app.js';
import { transferClip } from '../src/services/clipTransfer.js';
import { fetchClipBlob } from '../src/client/batchDownloads.js';

async function fixture(t, bytes) {
  const root = await mkdtemp(path.join(tmpdir(), 'clip-transfer-test-'));
  const file = path.join(root, 'clip.mp4');
  await writeFile(file, bytes);
  t.after(async () => {await unlink(file); await rmdir(root);});
  return file;
}

test('multi-megabyte binary API transfer preserves exact bytes, metadata and client MP4 type', async t => {
  const bytes = Buffer.alloc(5 * 1024 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const filePath = await fixture(t, bytes);
  const logs = [];
  let cleaned;
  const cleanupDone = new Promise(resolve => {cleaned = resolve;});
  const server = createApp({config: {}, logger: entry => logs.push(entry), downloadService: {
    prepare: async () => ({filePath, filename: 'clip.mp4', intro: {label: 'Intro'}, cleanup: async () => cleaned()}),
  }}).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => originalFetch(`http://127.0.0.1:${server.address().port}${url}`, options));
  let intro;
  const blob = await fetchClipBlob('M7lc1UVf-VE', {startSeconds: 0, endSeconds: 25}, undefined, {onIntroMetadata: value => {intro = value;}});
  assert.equal(blob.type, 'video/mp4');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes);
  assert.deepEqual(intro, {label: 'Intro'});
  await cleanupDone;
  assert.ok(logs.some(entry => entry.event === 'download_prepared' && entry.expectedBytes === bytes.length));
  assert.ok(logs.some(entry => entry.event === 'download_complete' && entry.bytesSent === bytes.length));
});

test('empty and oversized files fail before success headers; aborted response is reported', async t => {
  const file = await fixture(t, Buffer.alloc(0));
  const response = new EventEmitter();
  response.set = () => assert.fail('No success headers expected');
  await assert.rejects(transferClip(file, response), {code: 'EMPTY_CLIP'});
  const handle = await open(file, 'r+');
  await handle.truncate(50 * 1024 * 1024 + 1);
  await handle.close();
  await assert.rejects(transferClip(file, response), {code: 'CLIP_TOO_LARGE'});
  await writeFile(file, 'video bytes');
  response.set = () => {};
  response.end = () => response.emit('close');
  await assert.rejects(transferClip(file, response), {code: 'CLIP_TRANSFER_ABORTED'});
});

test('client rejects an incomplete body rather than saving a corrupt clip', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('partial', {headers: {'Content-Length': '100'}}));
  await assert.rejects(fetchClipBlob('M7lc1UVf-VE', {startSeconds: 0, endSeconds: 25}), /transfer was incomplete/);
});
