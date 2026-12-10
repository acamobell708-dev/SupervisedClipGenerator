import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { BackgroundMusicService, BACKGROUND_MUSIC_VOLUME } from '../src/services/backgroundMusicService.js';
import { ClipDownloadService, validateClipDownload } from '../src/services/clipDownloadService.js';
import { createApp } from '../src/app.js';
import { createTapeTimeline } from '../src/domain/tapeSlowdown.js';
import { AppError } from '../src/utils/AppError.js';

const selection = {videoId: 'M7lc1UVf-VE', startSeconds: 0, endSeconds: 10};
const metadata = {id: 'a'.repeat(16), label: 'Music', volume: BACKGROUND_MUSIC_VOLUME, startSeconds: 12, outputDuration: 11.4};

async function tempRoot(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'music-test-'));
  t.after(() => rmdir(directory)); // Service exports must clean up their own files.
  return directory;
}

test('music options accept only booleans and fail before acquisition when unavailable', async () => {
  for (const backgroundMusic of ['true', 1, null, {}, []]) {
    assert.throws(() => validateClipDownload({...selection, backgroundMusic}), {code: 'INVALID_MUSIC_OPTION'});
  }
  assert.equal(validateClipDownload({...selection, backgroundMusic: false}).backgroundMusic, false);
  await assert.rejects(new ClipDownloadService({run: () => assert.fail('Must not acquire media')})
    .prepare({...selection, backgroundMusic: true}), {code: 'MUSIC_UNAVAILABLE'});
});

test('music catalogue filters and validates MP3s, caches probes, refreshes files and hides paths', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'music-library-test-'));
  const files = ['One.mp3', 'broken.mp3', 'ignore.wav'];
  t.after(async () => {for (const file of files) await unlink(path.join(directory, file)); await rmdir(directory);});
  for (const file of files) await writeFile(path.join(directory, file), 'fixture');
  let probes = 0;
  const music = new BackgroundMusicService({directory, random: () => 0.99, run: async (_binary, args) => {
    probes++;
    if (args.at(-1).endsWith('broken.mp3')) return '{}';
    return JSON.stringify({streams: [{codec_type: 'audio'}], format: {duration: '3'}});
  }});
  const catalogue = await music.catalogue();
  assert.deepEqual(catalogue.tracks.map(track => track.label), ['One']);
  assert.equal(catalogue.warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(catalogue), /filePath|music-test/);
  await music.catalogue();
  assert.equal(probes, 3); // Valid track cached; invalid file can be repaired and rescanned.
  files.push('Two.MP3');
  await writeFile(path.join(directory, 'Two.MP3'), 'new track');
  assert.equal((await music.catalogue()).tracks.length, 2);
  const chosen = await music.select();
  assert.equal(chosen.label, 'Two');
  assert.equal(chosen.filePath, await realpath(path.join(directory, 'Two.MP3')));
  music.random = () => 0;
  assert.equal((await music.select()).label, 'One');
});

test('missing and empty libraries return an empty catalogue and an actionable export error', async t => {
  const root = await tempRoot(t);
  for (const directory of [root, path.join(root, 'missing')]) {
    const music = new BackgroundMusicService({directory, run: () => assert.fail('No files to probe')});
    assert.deepEqual(await music.catalogue(), {tracks: [], warnings: []});
    await assert.rejects(music.select(), {code: 'MUSIC_EMPTY'});
  }
  const service = new ClipDownloadService({backgroundMusicService: {select: async () => {throw new AppError('Add MP3 files.', 422, 'MUSIC_EMPTY');}},
    run: () => assert.fail('Empty music must fail before acquisition')});
  await assert.rejects(service.prepare({...selection, backgroundMusic: true}), {code: 'MUSIC_EMPTY'});
  assert.equal(service.busy, false);
});

for (const hasAudio of [true, false]) {
  test(`music loops over the finished timeline without re-encoding video; source audio=${hasAudio}`, async () => {
    const controller = new AbortController();
    const calls = [];
    const music = new BackgroundMusicService({directory: tmpdir(), run: async (binary, args, options) => {
      assert.equal(options.signal, controller.signal);
      calls.push({binary, args, options});
      if (binary === 'ffprobe') return JSON.stringify({streams: [
        {codec_type: 'video', duration: '11.4'}, ...(hasAudio ? [{codec_type: 'audio'}] : [])], format: {duration: '12'}});
    }});
    const mixed = await music.mix({filePath: path.join(tmpdir(), 'finished.mp4'), directory: tmpdir(),
      track: {...metadata, filePath: path.join(tmpdir(), 'track with spaces.mp3')}, signal: controller.signal});
    const args = calls.at(-1).args;
    const graph = args[args.indexOf('-filter_complex') + 1];
    assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
    assert.equal(args[args.indexOf('-t') + 1], '11.4');
    assert.equal(args[args.indexOf('-stream_loop') + 1], '-1');
    assert.match(graph, /^\[1:a:0\]atrim=start=12,asetpts=PTS-STARTPTS/);
    assert.match(graph, /volume=0\.36,apad/);
    assert.doesNotMatch(graph, /eval=frame/);
    assert.match(graph, /afade=t=out:st=10.4:d=1/);
    assert.equal(graph.includes('amix=inputs=2'), hasAudio);
    assert.equal(graph.includes('[0:a:0]'), hasAudio);
    assert.deepEqual(mixed.backgroundMusic, metadata);
    assert.equal(mixed.filePath, path.join(tmpdir(), 'clip-music.mp4'));
  });
}

for (const mode of ['plain', 'subtitles', 'shorts', 'tapeSlowdown', 'combined']) {
  test(`music runs after ${mode} processing and shares export cleanup`, async t => {
    const root = await tempRoot(t);
    const controller = new AbortController();
    const options = mode === 'combined' ? {subtitles: true, shorts: true, tapeSlowdown: true, lowerVideo: true} : mode === 'plain' ? {} : {[mode]: true};
    let processed;
    const render = async ({directory}) => {
      processed = path.join(directory, 'processed.mp4');
      await writeFile(processed, 'processed');
      return processed;
    };
    const service = new ClipDownloadService({tempRoot: root,
      run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'original');},
      subtitleService: {check: async () => {}, prepareCaptions: async () => {}, render},
      shortsService: {render},
      tapeService: {check: async () => {}, plan: async () => ({duration: 10, outputDuration: 11.4}), render},
      lowerVideoLibrary: {select: async () => ({id: 'lower'})},
      backgroundMusicService: {select: async signal => {assert.equal(signal, controller.signal); return {id: 'music'};},
        mix: async ({filePath, directory, track, tapePlan, signal}) => {
          assert.equal(Boolean(tapePlan), Boolean(options.tapeSlowdown));
          if (tapePlan) assert.equal(tapePlan.duration, 10);
          assert.equal(signal, controller.signal);
          assert.equal(track.id, 'music');
          assert.equal(filePath, processed || path.join(directory, 'clip.mp4'));
          const output = path.join(directory, 'music.mp4');
          await writeFile(output, 'mixed');
          return {filePath: output, backgroundMusic: metadata};
        }},
    });
    const clip = await service.prepare({...selection, ...options, backgroundMusic: true}, {signal: controller.signal});
    assert.deepEqual(clip.backgroundMusic, metadata);
    assert.match(clip.filename, /-music\.mp4$/);
    await clip.cleanup();
    assert.deepEqual(await readdir(root), []);
  });
}

test('disabled music bypasses the music library and mixer', async t => {
  const root = await tempRoot(t);
  const service = new ClipDownloadService({tempRoot: root,
    backgroundMusicService: {select: () => assert.fail('Music is off'), mix: () => assert.fail('Music is off')},
    run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'original');},
  });
  const clip = await service.prepare({...selection, backgroundMusic: false});
  assert.equal(clip.backgroundMusic, undefined);
  await clip.cleanup();
});

for (const code of ['MUSIC_MIX_FAILED', 'DOWNLOAD_CANCELLED']) {
  test(`music failure ${code} cleans temporary files and releases the export lock`, async t => {
    const root = await tempRoot(t);
    const service = new ClipDownloadService({tempRoot: root,
      run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'original');},
      backgroundMusicService: {select: async () => ({}), mix: async ({directory}) => {
        await writeFile(path.join(directory, 'partial.mp4'), 'partial');
        throw new AppError('Stopped', 502, code);
      }},
    });
    await assert.rejects(service.prepare({...selection, backgroundMusic: true}), {code});
    assert.equal(service.busy, false);
    assert.deepEqual(await readdir(root), []);
  });
}

test('music API exposes a catalogue, validates requests and returns selected track metadata with downloads', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'music-api-test-'));
  const filePath = path.join(directory, 'clip.mp4');
  await writeFile(filePath, 'MP4');
  t.after(async () => {await unlink(filePath); await rmdir(directory);});
  let acquisitions = 0;
  const app = createApp({config: {}, service: {}, backgroundMusicService: {catalogue: async () => ({tracks: [{id: metadata.id, label: metadata.label}], warnings: []})},
    downloadService: {prepare: async request => {
      acquisitions++;
      assert.equal(request.backgroundMusic, true);
      return {filePath, filename: 'clip-music.mp4', backgroundMusic: metadata, cleanup: async () => {}};
    }},
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const base = `http://127.0.0.1:${server.address().port}`;
  const catalogue = await fetch(`${base}/api/background-music`);
  assert.equal(catalogue.headers.get('cache-control'), 'no-store');
  assert.equal((await catalogue.json()).tracks[0].label, 'Music');
  const post = backgroundMusic => fetch(`${base}/api/clips/download`, {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({...selection, backgroundMusic})});
  const invalid = await post('true');
  assert.equal(invalid.status, 400);
  assert.equal(acquisitions, 0);
  const response = await post(true);
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(decodeURIComponent(response.headers.get('X-Background-Music'))), metadata);
  await response.arrayBuffer();
});


for (const hasAudio of [true, false]) {
  test(`music uses the exact tape plan and applies the track offset once; main audio=${hasAudio}`, async () => {
    const plan = createTapeTimeline(10);
    const calls = [];
    const controller = new AbortController();
    let resampled = false;
    const music = new BackgroundMusicService({directory: tmpdir(),
      tapeService: {resampleAudio: async options => {
        assert.equal(options.plan, plan);
        assert.equal(options.signal, controller.signal);
        assert.equal(options.inputPath, path.join(tmpdir(), 'music-source.wav'));
        assert.equal(options.outputPath, path.join(tmpdir(), 'music-tape.wav'));
        resampled = true;
      }},
      run: async (binary, args, options) => {
        assert.equal(options.signal, controller.signal);
        if (binary === 'ffprobe') return JSON.stringify({streams: [{codec_type: 'video', duration: String(plan.outputDuration)}, ...(hasAudio ? [{codec_type: 'audio'}] : [])]});
        calls.push(args);
      },
    });
    const result = await music.mix({filePath: path.join(tmpdir(), 'finished.mp4'), directory: tmpdir(),
      track: {id: 'music', label: 'Music', filePath: path.join(tmpdir(), 'track.mp3')}, tapePlan: plan, signal: controller.signal});
    assert.equal(resampled, true);
    assert.equal(calls.length, 2);
    assert.match(calls[0][calls[0].indexOf('-af') + 1], /^asetpts=N\/SR\/TB,atrim=start=12,asetpts=N\/SR\/TB$/);
    assert.equal(calls[0][calls[0].indexOf('-t') + 1], '10');
    const args = calls[1];
    assert.ok(args.includes(path.join(tmpdir(), 'music-tape.wav')));
    assert.ok(!args.includes('-stream_loop'));
    assert.doesNotMatch(args[args.indexOf('-filter_complex') + 1], /atrim=start=12/);
    assert.equal(args[args.indexOf('-c:v') + 1], 'copy');
    assert.equal(result.backgroundMusic.tapeSlowdown, true);
    assert.equal(result.backgroundMusic.volume, 0.36);
    assert.doesNotMatch(args[args.indexOf('-filter_complex') + 1], /eval=frame/);
  });
}
