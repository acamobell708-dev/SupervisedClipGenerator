import { readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { runExportProcess } from './clipDownloadService.js';
import { matchingFfprobePath } from './tapeSlowdownService.js';
import { AppError } from '../utils/AppError.js';

export const INTRO_AUDIO_VOLUME = 1.25;
export const INTRO_UNDERLYING_VOLUME = 0.2;

const audioExtensions = new Set(['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.flac']);
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export class IntroService {
  constructor({directory, ffmpegPath = 'ffmpeg', ffprobePath, run = runExportProcess, random = Math.random}) {
    Object.assign(this, {ffmpegPath, run, random});
    this.directory = path.resolve(directory);
    this.ffprobePath = ffprobePath || matchingFfprobePath(ffmpegPath);
    this.metadata = new Map();
    this.rotation = [];
    this.lastId = null;
  }
  async probe(filePath, signal) {
    const output = await this.run(this.ffprobePath, ['-v', 'error', '-show_entries',
      'format=duration:stream=codec_type,duration,width,height', '-of', 'json', filePath], {
      signal, captureStdout: true, timeoutMs: 10000,
      errorForExit: () => new AppError('Unreadable intro media.', 422, 'INTRO_MEDIA_INVALID'),
    });
    let data;
    try {data = JSON.parse(output);} catch {throw new AppError('Invalid intro media information.', 422, 'INTRO_MEDIA_INVALID');}
    const streams = Array.isArray(data?.streams) ? data.streams : [];
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    const primary = video || audio;
    const duration = Number(primary?.duration) > 0 ? Number(primary.duration) : Number(data?.format?.duration);
    return {duration, hasAudio: Boolean(audio), width: Number(video?.width), height: Number(video?.height)};
  }
  async scan(signal) {
    const audios = [], images = [];
    let root;
    try {root = await realpath(this.directory);}
    catch (error) {if (error.code === 'ENOENT') return {audios, images}; throw error;}
    const entries = (await readdir(root, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      signal?.throwIfAborted();
      const extension = path.extname(entry.name).toLowerCase();
      const isAudio = audioExtensions.has(extension);
      if (!entry.isFile() || (!isAudio && !imageExtensions.has(extension))) continue;
      try {
        const filePath = await realpath(path.join(root, entry.name));
        const relative = path.relative(root, filePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        const file = await stat(filePath);
        if (!file.isFile() || file.size > 20 * 1024 * 1024) continue;
        const key = `${filePath}:${file.size}:${file.mtimeMs}`;
        let info = this.metadata.get(key);
        if (!info) {
          info = await this.probe(filePath, signal);
          this.metadata.set(key, info);
        }
        if (isAudio && (!info.hasAudio || !Number.isFinite(info.duration) || info.duration <= 0 || info.duration > 60)) continue;
        if (!isAudio && (![info.width, info.height].every(value => Number.isInteger(value) && value > 0 && value <= 8192))) continue;
        const asset = {id: createHash('sha256').update(entry.name).digest('hex').slice(0, 16),
          label: entry.name, filePath, ...info};
        (isAudio ? audios : images).push(asset);
      } catch (error) {if (!['ENOENT', 'INTRO_MEDIA_INVALID'].includes(error.code)) throw error;}
    }
    return {audios, images};
  }
  async select(signal) {
    const {audios, images} = await this.scan(signal);
    if (!audios.length || !images.length) throw new AppError('Intro needs a playable audio and image in docs/intro. Add them or turn Intro off.', 422, 'INTRO_EMPTY');
    // A shuffled deck visits each audio once before repeating, including across batches.
    const available = new Map(audios.map(audio => [audio.id, audio]));
    this.rotation = this.rotation.filter(id => available.has(id));
    if (!this.rotation.length) {
      this.rotation = [...available.keys()];
      for (let i = this.rotation.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [this.rotation[i], this.rotation[j]] = [this.rotation[j], this.rotation[i]];
      }
      if (this.rotation.length > 1 && this.rotation.at(-1) === this.lastId) this.rotation.reverse();
    }
    this.lastId = this.rotation.pop();
    const image = images.find(asset => /^introLogo\./i.test(asset.label)) || images[0];
    return {audio: available.get(this.lastId), image};
  }
  async render({filePath, directory, selection, signal}) {
    const media = await this.probe(filePath, signal);
    if (!Number.isFinite(media.duration) || media.duration <= 0 || !media.width || !media.height) {
      throw new AppError('Could not inspect the clip for its intro.', 422, 'INTRO_CLIP_INVALID');
    }
    const duration = Math.min(selection.audio.duration, media.duration);
    const fadeIn = Math.min(0.2, duration / 4), fadeOut = Math.min(0.25, duration / 4);
    const width = Math.max(2, Math.floor(media.width * 0.75 / 2) * 2);
    const height = Math.max(2, Math.floor(media.height * 0.7 / 2) * 2);
    const graph = [
      '[0:v:0]setpts=PTS-STARTPTS[base]',
      `[1:v:0]setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,trim=duration=${duration},fade=t=in:st=0:d=${fadeIn}:alpha=1,fade=t=out:st=${duration - fadeOut}:d=${fadeOut}:alpha=1[logo]`,
      `[base][logo]overlay=(W-w)/2:(H-h)/2:eof_action=pass:repeatlast=0:enable='lt(t,${duration})',format=yuv420p[video]`,
      `[2:a:0]atrim=duration=${duration},asetpts=N/SR/TB,volume=${INTRO_AUDIO_VOLUME},apad,atrim=duration=${media.duration}[intro]`,
      ...(media.hasAudio ? [
        `[0:a:0]asetpts=PTS-STARTPTS,volume='if(lt(t,${duration}),${INTRO_UNDERLYING_VOLUME},1)':eval=frame,apad,atrim=duration=${media.duration}[original]`,
        '[original][intro]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]',
      ] : []),
      `[${media.hasAudio ? 'mixed' : 'intro'}]alimiter=limit=0.95:level=0:latency=1[audio]`,
    ].join(';');
    await this.run(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', filePath,
      '-loop', '1', '-framerate', '30', '-i', selection.image.filePath, '-i', selection.audio.filePath,
      '-filter_complex', graph, '-map', '[video]', '-map', '[audio]', '-t', String(media.duration),
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', 'clip-intro.mp4'], {
      cwd: directory, signal, timeoutMs: 300000,
      errorForExit: () => new AppError('Could not render the intro. Check the image/audio files or turn Intro off.', 502, 'INTRO_RENDER_FAILED'),
    });
    return {filePath: path.join(directory, 'clip-intro.mp4'), intro: {
      audioId: selection.audio.id, audio: selection.audio.label, imageId: selection.image.id, image: selection.image.label,
      durationSeconds: duration, volume: INTRO_AUDIO_VOLUME, underlyingVolumeDuringIntro: INTRO_UNDERLYING_VOLUME, fadeInSeconds: fadeIn, fadeOutSeconds: fadeOut,
    }};
  }
}
