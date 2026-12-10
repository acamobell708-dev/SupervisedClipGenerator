import { readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { runExportProcess } from './clipDownloadService.js';
import { matchingFfprobePath } from './tapeSlowdownService.js';
import { AppError } from '../utils/AppError.js';

export const BACKGROUND_MUSIC_VOLUME = 0.36;
export const BACKGROUND_MUSIC_START_SECONDS = 12;

export class BackgroundMusicService {
  constructor({directory, ffmpegPath = 'ffmpeg', ffprobePath, tapeService, run = runExportProcess, random = Math.random}) {
    this.directory = path.resolve(directory);
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath || matchingFfprobePath(ffmpegPath);
    this.run = run;
    this.random = random;
    this.tapeService = tapeService;
    this.metadata = new Map();
  }

  async probe(filePath, signal) {
    const output = await this.run(this.ffprobePath, ['-v', 'error', '-show_entries',
      'format=duration:stream=codec_type,duration', '-of', 'json', filePath], {
      signal, captureStdout: true, timeoutMs: 10_000,
      missingMessage: 'Background music needs ffprobe from your FFmpeg installation. Check FFPROBE_PATH.',
      errorForExit: () => new AppError('Could not inspect the media for background music.', 422, 'MUSIC_MEDIA_INVALID'),
    });
    let data;
    try { data = JSON.parse(output); }
    catch { throw new AppError('Invalid media information for background music.', 422, 'MUSIC_MEDIA_INVALID'); }
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const primary = streams.find(stream => stream.codec_type === 'video') || streams.find(stream => stream.codec_type === 'audio');
    const duration = Number(primary?.duration) > 0 ? Number(primary.duration) : Number(data.format?.duration);
    if (!primary || !Number.isFinite(duration) || duration <= 0) {
      throw new AppError('The media needs a playable stream and duration.', 422, 'MUSIC_MEDIA_INVALID');
    }
    return {duration, hasAudio: streams.some(stream => stream.codec_type === 'audio')};
  }

  async scan(signal) {
    const tracks = [], warnings = [];
    let root;
    try { root = await realpath(this.directory); }
    catch (error) { if (error.code === 'ENOENT') return {tracks, warnings}; throw error; }
    for (const entry of (await readdir(root, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
      signal?.throwIfAborted();
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.mp3') continue;
      try {
        const filePath = await realpath(path.join(root, entry.name));
        const relative = path.relative(root, filePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        const file = await stat(filePath);
        const key = `${filePath}:${file.size}:${file.mtimeMs}`;
        let info = this.metadata.get(key);
        if (!info) {
          info = await this.probe(filePath, signal);
          if (!info.hasAudio) throw new AppError('No audio stream.', 422, 'MUSIC_MEDIA_INVALID');
          this.metadata.set(key, info);
        }
        tracks.push({id: createHash('sha256').update(entry.name).digest('hex').slice(0, 16),
          label: path.parse(entry.name).name, duration: info.duration, filePath});
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        if (error.code !== 'MUSIC_MEDIA_INVALID') throw error;
        warnings.push(`${entry.name}: not a playable MP3`);
      }
    }
    return {tracks, warnings};
  }

  async catalogue(signal) {
    const {tracks, warnings} = await this.scan(signal);
    return {tracks: tracks.map(({filePath: _filePath, ...track}) => track), warnings};
  }

  async select(signal) {
    const {tracks} = await this.scan(signal);
    if (!tracks.length) throw new AppError('No background music is available. Add MP3 files to the music folder (default docs/music) or turn Random background music off.', 422, 'MUSIC_EMPTY');
    return tracks[Math.floor(this.random() * tracks.length)];
  }

  async mix({filePath, directory, track, tapePlan, signal}) {
    // Probe the finished video so music covers the actual timeline, including tape slowdown.
    const {duration, hasAudio} = await this.probe(filePath, signal);
    let musicPath = track.filePath;
    if (tapePlan) {
      if (!this.tapeService) throw new AppError('Music slowdown is unavailable. Restart the app.', 503, 'MUSIC_TAPE_UNAVAILABLE');
      const sourcePath = path.join(directory, 'music-source.wav');
      musicPath = path.join(directory, 'music-tape.wav');
      // Resolve the track offset and loops first, then apply the exact source-audio clock.
      await this.run(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-stream_loop', '-1', '-i', track.filePath, '-vn', '-af',
        `asetpts=N/SR/TB,atrim=start=${BACKGROUND_MUSIC_START_SECONDS},asetpts=N/SR/TB`,
        '-t', String(tapePlan.duration), '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', sourcePath], {
        cwd: directory, signal, timeoutMs: 300_000,
        errorForExit: () => new AppError('Could not prepare music for tape slowdown.', 502, 'MUSIC_MIX_FAILED'),
      });
      await this.tapeService.resampleAudio({inputPath: sourcePath, outputPath: musicPath, plan: tapePlan, signal});
    }
    const fadeDuration = Math.min(1, duration);
    const filter = [
      `[1:a:0]${tapePlan ? '' : `atrim=start=${BACKGROUND_MUSIC_START_SECONDS},`}asetpts=PTS-STARTPTS,volume=${BACKGROUND_MUSIC_VOLUME},apad,atrim=duration=${duration},afade=t=out:st=${duration - fadeDuration}:d=${fadeDuration}[music]`,
      ...(hasAudio ? [`[0:a:0]asetpts=PTS-STARTPTS,apad,atrim=duration=${duration}[original]`,
        '[original][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]'] : []),
      `[${hasAudio ? 'mixed' : 'music'}]alimiter=limit=0.95:level=0:latency=1[audio]`,
    ].join(';');
    await this.run(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', filePath,
      ...(tapePlan ? [] : ['-stream_loop', '-1']), '-i', musicPath, '-filter_complex', filter,
      '-map', '0:v:0', '-map', '[audio]', '-t', String(duration), '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', 'clip-music.mp4'], {
      cwd: directory, signal, timeoutMs: 300_000,
      errorForExit: () => new AppError('Could not mix background music. Check the MP3 file or turn Random background music off.', 502, 'MUSIC_MIX_FAILED'),
    });
    return {filePath: path.join(directory, 'clip-music.mp4'),
      backgroundMusic: {id: track.id, label: track.label, volume: BACKGROUND_MUSIC_VOLUME,
        startSeconds: BACKGROUND_MUSIC_START_SECONDS, outputDuration: duration,
        ...(tapePlan ? {tapeSlowdown: true} : {})}};
  }
}
