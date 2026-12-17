import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, unlink, rmdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { IntroService } from '../src/services/introService.js';
import { ClipDownloadService, validateClipDownload } from '../src/services/clipDownloadService.js';

const selection = {videoId: 'M7lc1UVf-VE', startSeconds: 0, endSeconds: 10};
const assets = {audio: {id: 'audio', label: 'Voice.wav', filePath: path.join(tmpdir(), 'Voice.wav'), duration: 3},
  image: {id: 'image', label: 'introLogo.png', filePath: path.join(tmpdir(), 'introLogo.png')}};

test('intro options are boolean and unavailable intros fail before downloading', async () => {
  for (const intro of [null, 'true', 1, {}]) assert.throws(() => validateClipDownload({...selection, intro}), {code: 'INVALID_INTRO_OPTION'});
  await assert.rejects(new ClipDownloadService({run: () => assert.fail('No tools should run')}).prepare({...selection, intro: true}), {code: 'INTRO_UNAVAILABLE'});
});

test('intro library validates files, prefers introLogo, and rotates audios without repetition', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'intro-library-'));
  const files = ['one.wav', 'two.mp3', 'three.wav', 'broken.wav', 'ignore.txt', 'a.png', 'introLogo.png'];
  t.after(async () => {for (const name of files) await unlink(path.join(directory, name)); await rmdir(directory);});
  for (const name of files) await writeFile(path.join(directory, name), 'fixture');
  let probes = 0;
  const intro = new IntroService({directory, random: () => 0.5, run: async (_binary, args) => {
    probes++;
    if (args.at(-1).endsWith('broken.wav')) return '{}';
    return JSON.stringify(args.at(-1).endsWith('.png') ? {streams: [{codec_type: 'video', width: 1080, height: 1920}]} :
      {streams: [{codec_type: 'audio'}], format: {duration: '3'}});
  }});
  const ids = [];
  for (let i = 0; i < 6; i++) {
    const chosen = await intro.select();
    ids.push(chosen.audio.id);
    assert.equal(chosen.image.label, 'introLogo.png');
  }
  assert.equal(probes, 6); // Metadata is reused on every export.
  assert.equal(new Set(ids.slice(0, 3)).size, 3);
  assert.equal(new Set(ids.slice(3)).size, 3);
  assert.notEqual(ids[2], ids[3]);
});

test('empty or incomplete intro libraries return an actionable error', async () => {
  const intro = new IntroService({directory: tmpdir()});
  for (const result of [{audios: [], images: []}, {audios: [assets.audio], images: []}]) {
    intro.scan = async () => result;
    await assert.rejects(intro.select(), {code: 'INTRO_EMPTY'});
  }
});

for (const hasAudio of [true, false]) {
  test(`intro overlays and mixes for its duration while preserving the clip timeline; main audio=${hasAudio}`, async () => {
    let args;
    const controller = new AbortController();
    const intro = new IntroService({directory: tmpdir(), run: async (binary, values, options) => {
      assert.equal(options.signal, controller.signal);
      if (binary === 'ffprobe') return JSON.stringify({streams: [{codec_type: 'video', width: 720, height: 1280, duration: '12'},
        ...(hasAudio ? [{codec_type: 'audio'}] : [])]});
      args = values;
    }});
    const rendered = await intro.render({filePath: 'finished.mp4', directory: tmpdir(), selection: assets, signal: controller.signal});
    assert.equal(args[args.indexOf('-t') + 1], '12');
    const graph = args[args.indexOf('-filter_complex') + 1];
    assert.match(graph, /overlay=\(W-w\)\/2:\(H-h\)\/2/);
    assert.match(graph, /fade=t=in:st=0:d=0.2:alpha=1/);
    assert.match(graph, /fade=t=out:st=2.75:d=0.25:alpha=1/);
    assert.match(graph, /enable='lt\(t,3\)'/);
    assert.match(graph, /\[2:a:0\]atrim=duration=3.*apad,atrim=duration=12/);
    assert.equal(graph.includes('amix=inputs=2'), hasAudio);
    assert.equal(graph.includes("volume='if(lt(t,3),0.2,1)':eval=frame"), hasAudio);
    assert.equal(rendered.intro.durationSeconds, 3);
    assert.equal(rendered.intro.volume, 1.25);
    assert.equal(rendered.intro.underlyingVolumeDuringIntro, 0.2);
    assert.match(graph, /volume=1\.25,apad/);
    assert.doesNotMatch(JSON.stringify(rendered.intro), /filePath/);
  });
}

test('short clips trim long intros and still have brief, non-overlapping image fades', async () => {
  const intro = new IntroService({directory: tmpdir(), run: async binary => binary === 'ffprobe'
    ? JSON.stringify({streams: [{codec_type: 'video', width: 320, height: 180, duration: '0.2'}]}) : undefined});
  const {intro: metadata} = await intro.render({filePath: 'short.mp4', directory: tmpdir(), selection: assets});
  assert.equal(metadata.durationSeconds, 0.2);
  assert.equal(metadata.fadeInSeconds, 0.05);
  assert.equal(metadata.fadeOutSeconds, 0.05);
});

for (const failure of [false, true]) {
  test(`intro runs after music and shares export cleanup; failure=${failure}`, async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'intro-export-'));
    t.after(() => rmdir(root));
    const service = new ClipDownloadService({tempRoot: root,
      run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'source');},
      backgroundMusicService: {select: async () => ({}), mix: async ({directory}) => {
        const filePath = path.join(directory, 'music.mp4'); await writeFile(filePath, 'music'); return {filePath};
      }},
      introService: {select: async () => assets, render: async ({filePath, directory, selection: chosen}) => {
        assert.equal(chosen, assets);
        assert.equal(path.basename(filePath), 'music.mp4');
        const output = path.join(directory, 'intro.mp4'); await writeFile(output, 'intro');
        if (failure) throw new Error('Render failed');
        return {filePath: output, intro: {audio: 'Voice.wav', durationSeconds: 3}};
      }},
    });
    const pending = service.prepare({...selection, intro: true, backgroundMusic: true});
    if (failure) await assert.rejects(pending, /Render failed/);
    else {const clip = await pending; assert.match(clip.filename, /-intro\.mp4$/); assert.equal(clip.intro.audio, 'Voice.wav'); await clip.cleanup();}
    assert.equal(service.busy, false);
    assert.deepEqual(await readdir(root), []);
  });
}

test('disabled intro does not select or process any assets', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'intro-disabled-')); t.after(() => rmdir(root));
  const service = new ClipDownloadService({tempRoot: root, introService: {select: () => assert.fail('Intro is off')},
    run: async (binary, _args, {cwd}) => {if (binary === 'yt-dlp') await writeFile(path.join(cwd, 'clip.mp4'), 'source');}});
  const clip = await service.prepare(selection); assert.equal(clip.intro, undefined); await clip.cleanup();
});
