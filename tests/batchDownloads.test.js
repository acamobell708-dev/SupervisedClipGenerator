import test from 'node:test';
import assert from 'node:assert/strict';
import { createClipZip, fetchClipBlob, prepareApprovedDownload } from '../src/client/batchDownloads.js';
import { getReviewClips } from '../src/client/reviewClips.js';

const result = {
  video: {id: 'M7lc1UVf-VE', durationSeconds: 120},
  clips: [{id: 'replay-1', startSeconds: 10, endSeconds: 20}, {id: 'replay-2', startSeconds: 30, endSeconds: 40}],
  timestampComments: [{id: 'comment-1', atSeconds: 45, text: '0:45 was great!', likes: 4}],
};

test('download connection failures explain server recovery; cancellation and server errors remain distinct', async t => {
  const clip = getReviewClips(result)[0];
  const mock = t.mock.method(globalThis, 'fetch', async () => {throw new TypeError('Failed to fetch');});
  await assert.rejects(fetchClipBlob(result.video.id, clip), /local download server.*terminal.*npm start/);
  const abort = new DOMException('Aborted', 'AbortError');
  mock.mock.mockImplementation(async () => {throw abort;});
  await assert.rejects(fetchClipBlob(result.video.id, clip), error => error === abort);
  mock.mock.mockImplementation(async () => new Response(JSON.stringify({error: 'Video is unavailable.'}), {status: 502}));
  await assert.rejects(fetchClipBlob(result.video.id, clip), /Video is unavailable/);
  mock.mock.mockImplementation(async () => ({ok: true, blob: async () => {throw new TypeError('terminated');}}));
  await assert.rejects(fetchClipBlob(result.video.id, clip), /connection was lost while receiving the clip/);
});

function readStoredZip(buffer) {
  const view = new DataView(buffer);
  const data = new Uint8Array(buffer);
  const footer = data.length - 22;
  assert.equal(view.getUint32(footer, true), 0x06054b50);
  const count = view.getUint16(footer + 10, true);
  let cursor = view.getUint32(footer + 16, true);
  const files = new Map();
  for (let index = 0; index < count; index++) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50);
    assert.equal(view.getUint16(cursor + 10, true), 0); // Stored, no compression.
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const local = view.getUint32(cursor + 42, true);
    const name = new TextDecoder().decode(data.slice(cursor + 46, cursor + 46 + nameLength));
    assert.equal(view.getUint32(local, true), 0x04034b50);
    assert.equal(view.getUint32(local + 14, true), view.getUint32(cursor + 16, true));
    const contentStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    files.set(name, {text: new TextDecoder().decode(data.slice(contentStart, contentStart + size)), crc: view.getUint32(cursor + 16, true)});
    cursor += 46 + nameLength + view.getUint16(cursor + 30, true) + view.getUint16(cursor + 32, true);
  }
  assert.equal(cursor, footer);
  return files;
}

test('batch downloads only approved replay and comment clips sequentially into one ZIP', async () => {
  const cards = getReviewClips(result);
  const approved = new Set([cards[0].id, cards[2].id]);
  const fetched = [], progress = [];
  let active = 0;
  const archive = await prepareApprovedDownload({result, approved,
    onProgress: step => {progress.push(step); approved.clear();},
    fetchClip: async (videoId, clip) => {
      assert.equal(videoId, result.video.id);
      assert.equal(active++, 0);
      await Promise.resolve();
      fetched.push(clip.id);
      active--;
      return new Blob([`MP4 for ${clip.startSeconds}`]);
    },
  });
  assert.deepEqual(fetched, [cards[0].id, cards[2].id]);
  assert.deepEqual(progress.map(step => [step.index, step.total, !!step.packing]), [[1, 2, false], [2, 2, false], [2, 2, true]]);
  assert.equal(archive.type, 'application/zip');
  const files = readStoredZip(await archive.arrayBuffer());
  assert.equal(files.get('01-replay-10-20.mp4').text, 'MP4 for 10');
  assert.equal(files.get('02-timestamp-comment-45-70.mp4').text, 'MP4 for 45');
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.deepEqual(manifest.selectedClips.map(clip => clip.id), fetched);
  assert.equal(files.size, 3);
});

test('ZIP headers contain correct CRC-32 and preserve UTF-8 filenames', async () => {
  const blob = await createClipZip([{name: 'vidéo.mp4', blob: new Blob(['123456789'])}]);
  const entry = readStoredZip(await blob.arrayBuffer()).get('vidéo.mp4');
  assert.equal(entry.text, '123456789');
  assert.equal(entry.crc, 0xcbf43926); // Standard CRC-32 test vector.
});

test('batch applies local subtitles to every approved window and records the render option', async () => {
  const cards = getReviewClips(result);
  let calls = 0;
  const archive = await prepareApprovedDownload({result, approved: new Set(cards.map(clip => clip.id)), subtitles: true,
    fetchClip: async (_videoId, _clip, _signal, options) => {
      assert.deepEqual(options, {subtitles: true});
      calls++;
      return new Blob(['captioned MP4']);
    },
  });
  assert.equal(calls, 3);
  const files = readStoredZip(await archive.arrayBuffer());
  assert.equal(files.get('03-timestamp-comment-45-70-subtitled.mp4').text, 'captioned MP4');
  assert.equal(JSON.parse(files.get('selections.json').text).renderOptions.subtitles, true);
});

test('individual subtitle request includes the option in the API body', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body).subtitles, true);
    return new Response(new Blob(['captioned MP4']));
  });
  assert.ok((await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {subtitles: true})).size);
});

test('individual requests pass tape slowdown independently of subtitles', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.tapeSlowdown, true);
    assert.equal(body.subtitles, undefined);
    return new Response(new Blob(['tape MP4']));
  });
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {tapeSlowdown: true});
});

test('batch snapshots the tape setting, applies it to each approved source, and records it', async () => {
  const cards = getReviewClips(result);
  let calls = 0;
  const archive = await prepareApprovedDownload({result, approved: new Set([cards[0].id, cards[2].id]), tapeSlowdown: true, subtitles: true,
    fetchClip: async (_id, _clip, _signal, options) => {
      assert.deepEqual(options, {subtitles: true, tapeSlowdown: true});
      calls++;
      return new Blob(['tape with captions']);
    },
  });
  const files = readStoredZip(await archive.arrayBuffer());
  assert.equal(calls, 2);
  assert.equal(files.get('02-timestamp-comment-45-70-subtitled-tape.mp4').text, 'tape with captions');
  assert.deepEqual(JSON.parse(files.get('selections.json').text).renderOptions, {subtitles: true, tapeSlowdown: true, shorts: false});
  assert.deepEqual(JSON.parse(files.get('selections.json').text).tapeSlowdownProfile, {startFraction: 0.5, endSpeed: 0.6});
});

test('individual requests send Shorts independently or combined with the other effects', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.shorts, true);
    return new Response(new Blob(['portrait MP4']));
  });
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {shorts: true});
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {shorts: true, subtitles: true, tapeSlowdown: true});
});

test('Shorts batch applies every effect consistently and records portrait output dimensions', async () => {
  const cards = getReviewClips(result);
  let count = 0;
  const archive = await prepareApprovedDownload({result, approved: new Set([cards[0].id, cards[2].id]), subtitles: true, tapeSlowdown: true, shorts: true,
    fetchClip: async (_id, _clip, _signal, options) => {
      assert.deepEqual(options, {subtitles: true, tapeSlowdown: true, shorts: true});
      count++;
      return new Blob(['portrait captioned tape MP4']);
    },
  });
  assert.equal(count, 2);
  const files = readStoredZip(await archive.arrayBuffer());
  assert.equal(files.get('02-timestamp-comment-45-70-subtitled-tape-shorts.mp4').text, 'portrait captioned tape MP4');
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.deepEqual(manifest.renderOptions, {subtitles: true, tapeSlowdown: true, shorts: true});
  assert.deepEqual(manifest.outputFormat, {width: 720, height: 1280, foregroundZoom: 1.35, layout: 'zoomed-blurred-background'});
});

test('empty approval selection makes no download requests', async () => {
  await assert.rejects(prepareApprovedDownload({result, approved: new Set(), fetchClip: () => assert.fail('Unexpected download')}), /Approve at least one/);
});

test('lower-video batch records the actual selected asset and offset for every clip', async () => {
  const cards = getReviewClips(result);
  const archive = await prepareApprovedDownload({result, approved: new Set([cards[0].id, cards[2].id]), lowerVideo: true,
    fetchClip: async (_id, clip, _signal, options) => {
      assert.equal(options.shorts, true);
      assert.equal(options.lowerVideoId, 'random');
      options.onMetadata({id: `asset-${clip.startSeconds}`, label: 'Parkour', category: 'minecraft-parkour', startSeconds: 2.5, outputDuration: 10});
      return new Blob(['lower panel MP4']);
    },
  });
  const files = readStoredZip(await archive.arrayBuffer());
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.equal(manifest.renderOptions.lowerVideo, true);
  assert.equal(manifest.outputFormat.layout, 'zoomed-blurred-background-with-lower-video');
  assert.deepEqual(manifest.selectedClips.map(clip => clip.lowerVideo.id), ['asset-10', 'asset-45']);
  assert.equal(manifest.selectedClips[0].lowerVideo.startSeconds, 2.5);
  assert.ok(files.has('01-replay-10-20-shorts-lower.mp4'));
});

test('individual lower-video request passes catalogue ID and reads export metadata', async t => {
  const metadata = {id: 'a'.repeat(16), label: 'Parkour', startSeconds: 3};
  let received;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.lowerVideo, true);
    assert.equal(body.lowerVideoId, metadata.id);
    assert.equal(body.shorts, true);
    return new Response(new Blob(['MP4']), {headers: {'X-Lower-Video': encodeURIComponent(JSON.stringify(metadata))}});
  });
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {lowerVideo: true, lowerVideoId: metadata.id, onMetadata: value => {received = value;}});
  assert.deepEqual(received, metadata);
});

test('cancellation stops the batch before the next clip and returns no partial ZIP', async () => {
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(prepareApprovedDownload({result, approved: new Set(getReviewClips(result).map(clip => clip.id)), signal: controller.signal,
    fetchClip: async (_videoId, _clip, signal) => {
      assert.equal(signal, controller.signal);
      count++;
      controller.abort();
      return new Blob(['MP4']);
    },
  }), {name: 'AbortError'});
  assert.equal(count, 1);
});

test('individual music requests send the option and read chosen track metadata independently of lower video', async t => {
  const metadata = {id: 'b'.repeat(16), label: 'Quiet track', volume: 0.15, outputDuration: 10};
  let received;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.backgroundMusic, true);
    assert.equal(body.shorts, undefined);
    return new Response(new Blob(['MP4']), {headers: {'X-Background-Music': encodeURIComponent(JSON.stringify(metadata))}});
  });
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {backgroundMusic: true, onMusicMetadata: value => {received = value;}});
  assert.deepEqual(received, metadata);
});

test('music batch requests a random choice for every clip and records each actual track with lower-video metadata', async () => {
  const cards = getReviewClips(result);
  const archive = await prepareApprovedDownload({result, approved: new Set([cards[0].id, cards[2].id]), backgroundMusic: true, lowerVideo: true,
    fetchClip: async (_id, clip, _signal, options) => {
      assert.equal(options.backgroundMusic, true);
      options.onMusicMetadata({id: `music-${clip.startSeconds}`, label: 'Music', volume: 0.15});
      options.onMetadata({id: 'lower-video'});
      return new Blob(['MP4 with music']);
    },
  });
  const files = readStoredZip(await archive.arrayBuffer());
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.equal(manifest.renderOptions.backgroundMusic, true);
  assert.deepEqual(manifest.selectedClips.map(clip => clip.backgroundMusic.id), ['music-10', 'music-45']);
  assert.equal(manifest.selectedClips[0].lowerVideo.id, 'lower-video');
  assert.ok(files.has('01-replay-10-20-shorts-lower-music.mp4'));
});

test('a failed clip stops further requests instead of silently skipping approved clips', async () => {
  let count = 0;
  await assert.rejects(prepareApprovedDownload({result, approved: new Set(getReviewClips(result).map(clip => clip.id)),
    fetchClip: async () => {
      if (++count === 2) throw new Error('Extraction unavailable');
      return new Blob(['MP4']);
    },
  }), /Extraction unavailable/);
  assert.equal(count, 2);
});

test('clip fetch forwards the range and abort signal and rejects JSON errors and empty media', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.signal, controller.signal);
    assert.deepEqual(JSON.parse(options.body), {videoId: result.video.id, startSeconds: 45, endSeconds: 70});
    return new Response(JSON.stringify({error: 'Install FFmpeg'}), {status: 503, headers: {'Content-Type': 'application/json'}});
  });
  await assert.rejects(fetchClipBlob(result.video.id, getReviewClips(result)[2], controller.signal), /Install FFmpeg/);
  globalThis.fetch.mock.mockImplementation(async () => new Response(new Blob([])));
  await assert.rejects(fetchClipBlob(result.video.id, getReviewClips(result)[0]), /empty/);
});


test('approved titles reach the download API and ZIP manifest with Shorts enabled', async () => {
  const clip = getReviewClips(result)[0];
  const title = 'This Changed Everything';
  const archive = await prepareApprovedDownload({result, approved: new Set([clip.id]), titles: {[clip.id]: title},
    fetchClip: async (_id, _clip, _signal, options) => {
      assert.equal(options.title, title);
      assert.equal(options.shorts, true);
      return new Blob(['titled MP4']);
    },
  });
  const files = readStoredZip(await archive.arrayBuffer());
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.equal(manifest.selectedClips[0].title, title);
  assert.equal(manifest.renderOptions.shorts, true);
});


test('intro batch requests fresh selections and records chosen audio/image per clip', async () => {
  const cards = getReviewClips(result);
  const archive = await prepareApprovedDownload({result, approved: new Set([cards[0].id, cards[1].id]), intro: true,
    fetchClip: async (_id, clip, _signal, options) => {
      assert.equal(options.intro, true);
      options.onIntroMetadata({audio: `voice-${clip.startSeconds}.wav`, image: 'introLogo.png', durationSeconds: 3});
      return new Blob(['intro MP4']);
    },
  });
  const files = readStoredZip(await archive.arrayBuffer());
  const manifest = JSON.parse(files.get('selections.json').text);
  assert.equal(manifest.renderOptions.intro, true);
  assert.deepEqual(manifest.selectedClips.map(clip => clip.intro.audio), ['voice-10.wav', 'voice-30.wav']);
  assert.ok(files.has('01-replay-10-20-intro.mp4'));
});

test('individual intro download sends the flag and reads server selection metadata', async t => {
  let received;
  const metadata = {audio: 'Voice.wav', image: 'introLogo.png', durationSeconds: 3};
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body).intro, true);
    return new Response(new Blob(['MP4']), {headers: {'X-Clip-Intro': encodeURIComponent(JSON.stringify(metadata))}});
  });
  await fetchClipBlob(result.video.id, getReviewClips(result)[0], undefined, {intro: true, onIntroMetadata: value => {received = value;}});
  assert.deepEqual(received, metadata);
});
