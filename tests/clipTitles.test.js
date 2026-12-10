import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile, rmdir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { validateClipTitle, buildTitleAss, normalizeGeneratedTitle, fitTitleLayout, titleAreaHeight } from '../src/domain/clipTitle.js';
import { OpenAIClient } from '../src/ai/openAI.js';
import { LocalSubtitleService } from '../src/services/localSubtitleService.js';
import { ClipTitleService } from '../src/services/clipTitleService.js';
import { ClipDownloadService } from '../src/services/clipDownloadService.js';
import { buildVideoFilterGraph } from '../src/domain/shortsLayout.js';
import { createApp } from '../src/app.js';

const selection = {videoId: 'M7lc1UVf-VE', startSeconds: 0, endSeconds: 25};
const title = 'This Changed Everything';

test('title checks enforce seven words, character and word width limits, plain text and safe ASS', () => {
  assert.equal(validateClipTitle(title), title);
  for (const bad of ['', 'one two three four five six seven eight', 'x'.repeat(21), 'Title: Hello', 'Hello\nWorld', '{\\pos(0,0)}Hi', '# Hello', '"Hello"', ' Hi', '<b>Hi</b>', ['Hi']]) {
    assert.throws(() => validateClipTitle(bad), {code: 'INVALID_CLIP_TITLE'});
  }
  const ass = buildTitleAss('This Incredible Moment Changed Everything Forever');
  assert.match(ass, /PlayResX: 720/);
  assert.match(ass, /\\N/);
  assert.match(ass, /Dialogue: 1,0:00:00.00/);
  const graph = buildVideoFilterGraph({shorts: true, title: true, subtitles: true});
  assert.match(graph, /160\+\(H-160-h\)\/2/);
  assert.match(graph, /ass=captions.ass,ass=title.ass/);
});

test('reusable AI wrapper bounds output, disables storage, parses text and hides provider errors', async () => {
  const ai = new OpenAIClient({apiKey: 'test-key', budget: {reserve: async () => ({}), settle: async () => {}}, fetchImpl: async (_url, options) => {
    if (_url.endsWith('/input_tokens')) return Response.json({input_tokens: 20});
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.deepEqual(body.reasoning, {effort: 'none'});
    assert.equal(body.max_output_tokens, 48);
    assert.equal(body.instructions, 'Only title');
    return Response.json({status: 'completed', output: [{type: 'message', content: [{type: 'output_text', text: title}]}]});
  }});
  assert.equal(await ai.ask('content', {model: 'gpt-5.4', instructions: 'Only title', reasoningEffort: 'none'}), title);
  assert.throws(() => new OpenAIClient({apiKey: ''}).check(), {code: 'OPENAI_KEY_MISSING'});
  ai.fetch = async url => url.endsWith('/input_tokens') ? Response.json({input_tokens: 20}) : Response.json({error: 'secret provider details'}, {status: 429});
  await assert.rejects(ai.ask('x'), {code: 'OPENAI_REQUEST_FAILED'});
  ai.fetch = async url => url.endsWith('/input_tokens') ? Response.json({input_tokens: 20}) : Response.json({status: 'incomplete'});
  await assert.rejects(ai.ask('x'), {code: 'OPENAI_INCOMPLETE'});
});

test('comment titles avoid transcription, bound context, validate output and cache repeated approvals', async () => {
  let calls = 0;
  const ai = {check() {}, ask: async (input, options) => {
    calls++;
    assert.ok(input.length <= 1200);
    assert.match(options.instructions, /ONLY the title/);
    assert.equal(options.model, 'gpt-5.4');
    assert.equal(options.reasoningEffort, 'none');
    return title;
  }};
  const service = new ClipTitleService({ai, downloadService: {prepare: () => assert.fail('Comment available')}});
  const input = {...selection, comment: 'A'.repeat(2000)};
  assert.equal(await service.generate(input), title);
  assert.equal(await service.generate(input), title);
  assert.equal(calls, 1);
  ai.ask = async () => 'one two three four five six seven eight';
  assert.equal(await service.generate({...selection, comment: 'different'}), 'one two three four five six seven');
  assert.equal(service.busy, false);
});

test('transcript titles use only the selected window and clean acquired media on success and failure', async () => {
  let cleaned = 0, content;
  const service = new ClipTitleService({ai: {check() {}, ask: async input => {content = input; return title;}},
    downloadService: {prepare: async input => {
      assert.equal(input.videoId, selection.videoId);
      return {filePath: path.join(tmpdir(), 'clip.mp4'), cleanup: async () => {cleaned++;}};
    }},
    subtitleService: {check: async () => {}, transcribe: async () => ({words: [{start: 0, text: 'Interesting speech'}, {start: 26, text: 'Outside window'}]})},
  });
  assert.equal(await service.generate(selection), title);
  assert.equal(content, 'Interesting speech');
  assert.equal(cleaned, 1);
  service.ai.ask = async () => {throw new Error('Offline');};
  await assert.rejects(service.generate({...selection, startSeconds: 1}));
  assert.equal(cleaned, 2);
  assert.equal(service.busy, false);
});

test('download title forces Shorts and prepares a safe overlay before the shared video render', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'title-test-'));
  t.after(() => rmdir(root));
  const service = new ClipDownloadService({tempRoot: root,
    run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'mp4');},
    shortsService: {render: async ({directory, title: enabled}) => {
      assert.equal(enabled, true);
      assert.match((await readFile(path.join(directory, 'title.ass'), 'utf8')).replaceAll('\\N', ' '), /This Changed Everything/);
      return path.join(directory, 'clip.mp4');
    }},
  });
  const clip = await service.prepare({...selection, title});
  assert.match(clip.filename, /-shorts/);
  await clip.cleanup();
});

test('title API returns only the validated title field and propagates cancellation', async t => {
  let signal;
  const app = createApp({config: {}, service: {}, clipTitleService: {generate: async (_input, options) => {signal = options.signal; return title;}}});
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/clips/title`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(selection)});
  assert.deepEqual(await response.json(), {title});
  assert.ok(signal instanceof AbortSignal);
});


for (const useComment of [true, false]) {
  test(`video title accompanies ${useComment ? 'comment' : 'transcript'} context and affects cache identity`, async () => {
    const requests = [];
    const service = new ClipTitleService({ai: {check() {}, ask: async input => {requests.push(input); return title;}},
      downloadService: {prepare: async () => ({filePath: path.join(tmpdir(), 'clip.mp4'), cleanup: async () => {}})},
      subtitleService: {check: async () => {}, transcribe: async () => ({words: [{start: 0, text: 'Clip content'}]})},
    });
    const input = {...selection, videoTitle: '  Original\n Video  ', ...(useComment ? {comment: 'Clip content'} : {})};
    await service.generate(input);
    await service.generate(input);
    assert.equal(requests.length, 1);
    assert.equal(requests[0], `Video: Original Video\n${useComment ? 'Comment' : 'Transcript'}: Clip content`);
    await service.generate({...input, videoTitle: 'B'.repeat(300)});
    assert.equal(requests[1].split('\n')[0], 'Video: ' + 'B'.repeat(160));
    await assert.rejects(service.generate({...input, videoTitle: {text: 'Invalid'}}), {code: 'INVALID_TITLE_CONTEXT'});
  });
}


test('AI title formatting and excessive length are repaired locally with strict final validation', () => {
  for (const raw of ['Title: “This Changed Everything” 🔥', '**This Changed Everything**', '{"title":"This Changed Everything"}', 'This Changed Everything\nHere is an explanation']) {
    assert.equal(normalizeGeneratedTitle(raw), title);
  }
  const repaired = normalizeGeneratedTitle('A very long and surprising title that breaks the seven word limit');
  assert.equal(validateClipTitle(repaired), repaired);
  assert.ok(repaired.split(' ').length <= 7);
  assert.equal(normalizeGeneratedTitle('🔥🔥', 'The turning point'), 'The turning point');
});


test('approval, repeated exports and service restart reuse one transcript and one generated title for the exact window', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'approved-assets-'));
  const cacheRoot = path.join(root, 'transcripts');
  t.after(async () => {
    for (const name of await readdir(cacheRoot)) await unlink(path.join(cacheRoot, name));
    await rmdir(cacheRoot); await rmdir(root);
  });
  let transcriptions = 0, generations = 0;
  const transcript = {width: 1280, height: 720, words: [{start: 0, end: 1, text: 'This changed everything.'}]};
  const subtitleService = new LocalSubtitleService({transcriptCacheRoot: cacheRoot,
    worker: {check: async () => {}, transcribe: async () => {transcriptions++; return transcript;}},
  });
  const downloadService = new ClipDownloadService({tempRoot: root, subtitleService,
    run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'source');},
    shortsService: {render: async ({directory}) => {
      assert.match(await readFile(path.join(directory, 'captions.ass'), 'utf8'), /This changed everything/);
      return path.join(directory, 'clip.mp4');
    }},
  });
  const titles = new ClipTitleService({subtitleService, downloadService,
    ai: {check() {}, ask: async () => {generations++; return 'Title: “This Changed Everything” 🔥';}},
  });
  const approvedTitle = await titles.generate(selection);
  assert.equal(approvedTitle, title);
  for (let i = 0; i < 2; i++) {
    const exported = await downloadService.prepare({...selection, title: approvedTitle, subtitles: true});
    await exported.cleanup();
  }
  assert.equal(await titles.generate(selection), approvedTitle);
  assert.equal(transcriptions, 1);
  assert.equal(generations, 1);
  // A fresh service still loads the saved transcript, without invoking Whisper.
  downloadService.subtitleService = new LocalSubtitleService({transcriptCacheRoot: cacheRoot,
    worker: {check: async () => {}, transcribe: () => assert.fail('Must reuse persisted approval transcript')},
  });
  const exported = await downloadService.prepare({...selection, title: approvedTitle, subtitles: true});
  await exported.cleanup();
  await titles.generate({...selection, endSeconds: 24});
  assert.equal(transcriptions, 2); // Different timings require a different transcript.
  assert.equal(generations, 2);
});


test('export titles grow into available blur and wrap instead of staying capped at 42 pixels', () => {
  const compact = fitTitleLayout('Apps Exploded After Launch', 160);
  const roomy = fitTitleLayout('Apps Exploded After Launch', 440);
  assert.ok(compact.fontSize > 42);
  assert.ok(roomy.fontSize > compact.fontSize);
  assert.ok(roomy.lines.length > 1 && roomy.lines.length <= 3);
  assert.equal(roomy.lines.join(' '), 'Apps Exploded After Launch');
  assert.ok(roomy.fontSize * roomy.lines.length * 1.25 <= 440 - 48);
  const ass = buildTitleAss('Apps Exploded After Launch', {areaHeight: 440});
  assert.match(ass, /\\an5\\pos\(360,220\)/);
  assert.match(ass, /\\N/);
});

test('title area follows source geometry and keeps portrait titles inside the reserved blur', () => {
  assert.equal(titleAreaHeight(720, 1280, true), 160);
  assert.equal(titleAreaHeight(undefined, undefined), 160);
  assert.ok(titleAreaHeight(1920, 1080, true) > 200);
  assert.ok(titleAreaHeight(1920, 1080) > titleAreaHeight(1920, 1080, true));
  for (const text of ['WOW', 'WWWWWWWWWWWWWWWWWWWW', 'The Most Unexpected Moment Of The Day', '這是一個令人驚訝的時刻']) {
    const layout = fitTitleLayout(text, 160);
    assert.ok(layout.fontSize > 0);
    assert.ok(layout.fontSize * layout.lines.length * 1.25 <= 112);
    assert.equal(layout.lines.join(' '), text);
  }
});
