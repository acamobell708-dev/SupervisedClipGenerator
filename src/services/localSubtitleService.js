import { readFile, writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runExportProcess } from './clipDownloadService.js';
import { buildSubtitleAss } from '../domain/subtitles.js';
import { SHORTS_DIMENSIONS } from '../domain/shortsLayout.js';
import { AppError } from '../utils/AppError.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export class LocalSubtitleService {
  constructor({pythonPath, ffmpegPath = 'ffmpeg', model = 'base', language = 'auto', timeoutMs = 300_000, worker, run = runExportProcess, transcriptCacheRoot = path.join(root, '.cache/clip-transcripts')} = {}) {
    this.pythonPath = pythonPath || path.join(root, '.venv-subtitles', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    this.ffmpegPath = ffmpegPath;
    this.model = model;
    this.language = language;
    this.timeoutMs = timeoutMs;
    this.run = run;
    this.worker = worker;
    this.transcriptCacheRoot = transcriptCacheRoot;
    this.transcribing = new Map();
  }
  pythonArguments() {
    return [path.join(root, 'scripts/transcribe.py'), '--model', this.model, '--language', this.language,
      '--model-dir', path.join(root, '.cache/whisper-models'), '--cache-dir', path.join(root, '.cache/transcripts')];
  }
  processOptions(signal) {
    return {signal, timeoutMs: this.timeoutMs,
      missingMessage: 'Local subtitles need setup. Run npm run setup:subtitles, then restart the app.',
      timeoutMessage: 'Local subtitle generation timed out. Try WHISPER_MODEL=tiny or turn subtitles off.',
      errorForExit: stderr => {
        if (stderr.includes('SUBTITLES_SETUP_REQUIRED')) return new AppError('Local subtitles need setup. Run npm run setup:subtitles, then restart the app.', 503, 'SUBTITLES_SETUP_REQUIRED');
        if (stderr.includes('SUBTITLES_NO_SPEECH')) return new AppError('No speech was detected. Turn off white subtitles to download the original clip.', 422, 'SUBTITLES_NO_SPEECH');
        return new AppError('Local transcription failed. Check the Python setup and WHISPER_LANGUAGE, or turn subtitles off.', 502, 'SUBTITLES_FAILED');
      },
    };
  }
  async check({signal} = {}) {
    if (this.worker) return this.worker.check({signal});
    await this.run(this.pythonPath, [...this.pythonArguments(), '--check'], {...this.processOptions(signal), timeoutMs: 30_000});
  }
  async transcribe({filePath, directory, cacheKey, signal}) {
    if (!cacheKey) return this.transcribeUncached({filePath, directory, signal});
    signal?.throwIfAborted();
    const key = createHash('sha256').update(JSON.stringify([1, this.model, this.language, cacheKey])).digest('hex');
    const cachedPath = path.join(this.transcriptCacheRoot, `${key}.json`);
    let job = this.transcribing.get(key);
    if (!job) {
      job = (async () => {
        try {
          const cached = JSON.parse(await readFile(cachedPath, 'utf8'));
          if (Array.isArray(cached?.words) && Number.isFinite(cached.width) && Number.isFinite(cached.height)) return cached;
        } catch (error) {if (!['ENOENT'].includes(error.code) && !(error instanceof SyntaxError)) throw error;}
        const transcript = await this.transcribeUncached({filePath, directory, signal});
        signal?.throwIfAborted();
        await mkdir(this.transcriptCacheRoot, {recursive: true});
        const temporary = `${cachedPath}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(transcript), 'utf8');
          await rename(temporary, cachedPath);
        } finally {await unlink(temporary).catch(error => {if (error.code !== 'ENOENT') throw error;});}
        return transcript;
      })();
      this.transcribing.set(key, job);
    }
    try {
      const transcript = await job;
      signal?.throwIfAborted();
      await writeFile(path.join(directory, 'transcript.json'), JSON.stringify(transcript), 'utf8');
      return transcript;
    } finally {if (this.transcribing.get(key) === job) this.transcribing.delete(key);}
  }
  async transcribeUncached({filePath, directory, signal}) {
    if (this.worker) {
      const transcript = await this.worker.transcribe(filePath, {signal});
      if (!Array.isArray(transcript?.words)) throw new AppError('Local transcription returned invalid words.', 502, 'SUBTITLES_INVALID');
      await writeFile(path.join(directory, 'transcript.json'), JSON.stringify(transcript), 'utf8');
      return transcript;
    }
    await this.run(this.pythonPath, [...this.pythonArguments(), '--input', filePath, '--output', path.join(directory, 'transcript.json')], this.processOptions(signal));
    let transcript;
    try { transcript = JSON.parse(await readFile(path.join(directory, 'transcript.json'), 'utf8')); }
    catch { throw new AppError('Local transcription returned invalid data. Please retry.', 502, 'SUBTITLES_INVALID'); }
    if (!Array.isArray(transcript?.words)) throw new AppError('Local transcription returned invalid words.', 502, 'SUBTITLES_INVALID');
    return transcript;
  }
  async prepareCaptions({filePath, directory, duration, mapTime, shorts = false, lowerVideo = false, cacheKey, signal}) {
    let transcript = await this.transcribe({filePath, directory, cacheKey, signal});
    if (shorts) transcript = {...transcript, ...SHORTS_DIMENSIONS};
    await writeFile(path.join(directory, 'captions.ass'), buildSubtitleAss(transcript, duration, {mapTime, portraitSafeArea: shorts, lowerVideo}), 'utf8');
  }
  async render({filePath, directory, duration, cacheKey, signal}) {
    await this.prepareCaptions({filePath, directory, duration, cacheKey, signal});
    await this.run(this.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', 'clip.mp4',
      '-vf', 'ass=captions.ass', '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
      '-c:a', 'copy', '-movflags', '+faststart', 'clip-captioned.mp4'], {
      cwd: directory, signal, timeoutMs: this.timeoutMs,
      errorForExit: () => new AppError('Could not render subtitles. FFmpeg needs libass and libx264 support.', 503, 'SUBTITLES_RENDER_FAILED'),
    });
    return path.join(directory, 'clip-captioned.mp4');
  }
}
