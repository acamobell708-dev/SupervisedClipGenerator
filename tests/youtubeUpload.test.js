import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { YouTubeOAuth } from '../src/auth/youtubeOAuth.js';
import { YouTubeUploadClient } from '../src/services/youtubeUploadClient.js';
import { YouTubeBatchUpload } from '../src/services/youtubeBatchUpload.js';
import { ClipDownloadService } from '../src/services/clipDownloadService.js';
import { AppError } from '../src/utils/AppError.js';

const channelId = 'UC' + 'a'.repeat(22);
const result = {id: 'M7lc1UVf-VE', channelId, visibility: 'unlisted'};
const clip = {videoId: 'aaaaaaaaaaa', startSeconds: 5, endSeconds: 30, title: 'An Exact Clip Title', intro: true};
const batch = {channelId, description: 'My test', clips: [clip]};
const uploadUrl = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=example';

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'youtube-upload-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}

test('source 403 retries once per clip, then a manual retry skips prior uploads', async t => {
  const root = await workspace(t);
  const attempts = new Map();
  const uploaded = [];
  const renderer = new ClipDownloadService({
    tempRoot: root, shortsService: {render: async ({directory}) => path.join(directory, 'clip.mp4')},
    run: async (tool, args, options) => {
    if (tool !== 'yt-dlp') return;
    const section = args[args.indexOf('--download-sections') + 1];
    const count = (attempts.get(section) || 0) + 1;
    attempts.set(section, count);
    const failures = section === '*5-30' ? 1 : 2;
    if (count <= failures) throw options.errorForExit('[https] HTTP error 403 Forbidden');
    await writeFile(path.join(options.cwd, 'clip.mp4'), 'prepared media');
    },
  });
  const service = new YouTubeBatchUpload({directory: path.join(root, 'history'), renderer, client: {
    start: async ({title}) => ({title}),
    send: async ({title}) => {
      uploaded.push(title);
      return {...result, id: uploaded.length === 1 ? result.id : 'bbbbbbbbbbb'};
    },
  }});
  const body = {...batch, clips: [{...clip, intro: false},
    {...clip, intro: false, startSeconds: 31, endSeconds: 56, title: 'Second Clip'}]};
  const {id} = await service.submit(channelId, body, async () => 'token');
  await service.close();
  const failed = await service.status(channelId, id);
  assert.equal(failed.state, 'failed');
  assert.match(failed.clips[1].error, /after one automatic retry.*Retry remaining clips/);
  assert.deepEqual(uploaded, [clip.title]);
  assert.deepEqual([...attempts.values()], [2, 2]);

  await service.submit(channelId, null, async () => 'token', id);
  await service.close();
  assert.equal((await service.status(channelId, id)).state, 'complete');
  assert.deepEqual(uploaded, [clip.title, 'Second Clip']);
  assert.deepEqual([...attempts.values()], [2, 3]);
});

test('OAuth callback binds state to the browser, verifies the channel and only exposes a signed cookie', async t => {
  let exchange;
  const oauth = new YouTubeOAuth({
    clientId: 'client', clientSecret: 'confidential', sessionSecret: 's'.repeat(48),
    fetchImpl: async (url, options) => {
      if (String(url).includes('/token')) {
        exchange = options.body;
        return Response.json({access_token: 'server-token', refresh_token: 'server-refresh'});
      }
      assert.equal(url.searchParams.get('mine'), 'true');
      assert.equal(options.headers.Authorization, 'Bearer server-token');
      return Response.json({items: [{id: channelId, snippet: {title: 'My Channel'}}]});
    },
  });
  const batchCalls = [];
  const server = createApp({config: {}, youtubeOAuth: oauth,
    youtubeBatches: {submit: async (channel, body, getToken, retryId) => {
      batchCalls.push({channel, body, retryId});
      assert.equal(await getToken(), 'server-token');
      return {state: 'running'};
    }},
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const base = 'http://127.0.0.1:' + server.address().port;
  oauth.origin = base;
  oauth.redirectUri = base + '/auth/google/callback';
  const start = await fetch(base + '/auth/google/start', {redirect: 'manual'});
  const authorization = new URL(start.headers.get('location'));
  assert.match(authorization.searchParams.get('scope'), /youtube\.upload/);
  const stateCookie = start.headers.get('set-cookie').split(';')[0];
  const callback = base + '/auth/google/callback?code=test&state=' + authorization.searchParams.get('state');
  assert.equal((await fetch(callback)).status, 400);
  assert.equal(exchange, undefined);
  const signedIn = await fetch(callback, {headers: {Cookie: stateCookie}});
  assert.equal(signedIn.status, 200);
  assert.equal(createHash('sha256').update(exchange.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'));
  assert.equal((await fetch(callback, {headers: {Cookie: stateCookie}})).status, 400);
  const cookie = signedIn.headers.getSetCookie().find(value => value.startsWith('scg_youtube_session='));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const auth = {Cookie: cookie.split(';')[0]};
  const connection = await fetch(base + '/api/youtube/connection', {headers: auth});
  assert.deepEqual(await connection.json(), {configured: true, origin: base, channel: {id: channelId, title: 'My Channel'}});
  const submit = (suffix, origin, cookies = auth) => fetch(base + '/api/youtube/uploads' + suffix, {method: 'POST',
    headers: {...cookies, Origin: origin, 'Content-Type': 'application/json'}, body: JSON.stringify(batch)});
  assert.equal((await submit('', 'https://another.example')).status, 403);
  assert.equal((await submit('', base, {})).status, 401);
  assert.equal((await submit('', base)).status, 202);
  const retryId = 'a'.repeat(64);
  assert.equal((await submit('/' + retryId + '/retry', base)).status, 202);
  assert.deepEqual(batchCalls, [{channel: channelId, body: batch, retryId: undefined}, {channel: channelId, body: null, retryId}]);
});

test('upload streams only the remaining bytes after an interruption and sets exact metadata', async t => {
  const root = await workspace(t);
  const filePath = path.join(root, 'clip.mp4');
  await writeFile(filePath, '0123456789');
  const sent = [];
  let calls = 0;
  const client = new YouTubeUploadClient({pause: async () => {}, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(options.headers.Authorization, 'Bearer token');
    if (options.method === 'POST') {
      assert.equal(new URL(url).searchParams.get('uploadType'), 'resumable');
      assert.equal(new URL(url).searchParams.get('notifySubscribers'), 'false');
      assert.deepEqual(JSON.parse(options.body), {snippet: {title: clip.title, description: 'My test'}, status: {privacyStatus: 'unlisted'}});
      return new Response(null, {headers: {Location: uploadUrl}});
    }
    if (!options.body) {
      assert.equal(options.headers['Content-Range'], 'bytes */10');
      return new Response(null, {status: 308, headers: {Range: 'bytes=0-3'}});
    }
    let contents = '';
    for await (const chunk of options.body) contents += chunk;
    sent.push([options.headers['Content-Range'], contents]);
    if (sent.length === 1) throw new TypeError('Lost response');
    return Response.json({id: result.id, snippet: {channelId}, status: {privacyStatus: 'unlisted'}}, {status: 201});
  }});
  const session = await client.start({accessToken: 'token', title: clip.title, description: 'My test', visibility: 'unlisted', filePath});
  assert.deepEqual(await client.send(session, filePath, 'token'), result);
  assert.deepEqual(sent, [['bytes 0-9/10', '0123456789'], ['bytes 4-9/10', '456789']]);
  assert.equal(calls, 4);
});

test('a persisted partial batch retries only unconfirmed clips and reconciles a lost success response', async t => {
  const directory = await workspace(t);
  const rendered = [], uploaded = [];
  let cleaned = 0;
  const renderer = {prepare: async selection => {
    rendered.push(selection);
    return {filePath: selection.title, cleanup: async () => {cleaned++;}};
  }};
  const client = {
    start: async ({filePath, title, visibility, description}) => {
      assert.equal(filePath, title);
      assert.equal(visibility, 'unlisted');
      assert.equal(description, 'My test');
      return {url: uploadUrl, size: 10};
    },
    send: async (_session, filePath) => {
      uploaded.push(filePath);
      if (uploaded.length === 2) throw new AppError('Connection lost', 502, 'YOUTUBE_UPLOAD_INTERRUPTED');
      return result;
    },
    probe: async () => ({result: {...result, id: 'bbbbbbbbbbb'}}),
  };
  const service = new YouTubeBatchUpload({directory, renderer, client});
  const body = {...batch, clips: [clip, {...clip, startSeconds: 31, endSeconds: 58, title: 'Another Exact Title'}]};
  const first = await service.submit(channelId, body, async () => 'token');
  assert.equal(first.state, 'running');
  await assert.rejects(service.submit(channelId, body, async () => 'token'), {code: 'UPLOAD_BUSY'});
  await service.close();
  const saved = await service.status(channelId, first.id);
  assert.equal(saved.state, 'failed');
  assert.equal(saved.clips[0].video.id, result.id);
  assert.doesNotMatch(JSON.stringify(saved), /upload_id|filePath/);
  const restarted = new YouTubeBatchUpload({directory, renderer, client});
  await restarted.submit(channelId, null, async () => 'token', first.id);
  await restarted.close();
  const final = await restarted.status(channelId, first.id);
  assert.equal(final.state, 'complete');
  assert.deepEqual(final.clips.map(item => item.video.id), [result.id, 'bbbbbbbbbbb']);
  assert.deepEqual(uploaded, [clip.title, 'Another Exact Title']);
  assert.equal(rendered.length, 2);
  assert.equal(rendered[0].intro, true);
  assert.equal(cleaned, 2);
  assert.equal((await restarted.submit(channelId, body, async () => assert.fail('No new upload expected'))).state, 'complete');
});

test('unknown expired sessions are never silently restarted and returned visibility mismatches halt the batch', async t => {
  const directory = await workspace(t);
  let sent = 0;
  const service = new YouTubeBatchUpload({directory, renderer: {prepare: async () => ({filePath: 'clip', cleanup: async () => {}})},
    client: {
      start: async () => ({url: uploadUrl, size: 10}),
      send: async () => {
        if (++sent === 1) throw new AppError('Connection lost');
        return {...result, visibility: 'private'};
      },
      probe: async () => {throw new AppError('Check YouTube Studio', 409, 'YOUTUBE_UPLOAD_UNCONFIRMED');},
    },
  });
  await assert.rejects(service.submit(channelId, {...batch, clips: [{...clip, title: undefined}]}, async () => 'token'), {code: 'INVALID_CLIP_TITLE'});
  await assert.rejects(service.submit(channelId, {...batch, channelId: 'UC' + 'b'.repeat(22)}, async () => 'token'), {code: 'UPLOAD_CHANNEL_CHANGED'});
  const first = await service.submit(channelId, batch, async () => 'token');
  await service.close();
  await service.submit(channelId, null, async () => 'token', first.id);
  await service.close();
  assert.equal(sent, 1);
  assert.match((await service.status(channelId)).clips[0].error, /Studio/);
  await service.submit(channelId, {...batch, clips: [{...clip, title: 'Different Clip'}]}, async () => 'token');
  await service.close();
  const reviewed = await service.status(channelId);
  assert.equal(reviewed.state, 'review');
  assert.equal(reviewed.clips[0].video.visibility, 'private');
  await service.submit(channelId, null, async () => 'token', reviewed.id);
  assert.equal(sent, 2);
});
