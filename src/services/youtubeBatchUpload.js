import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { validateClipDownload } from './clipDownloadService.js';
import { validateClipTitle } from '../domain/clipTitle.js';
import { AppError } from '../utils/AppError.js';

const VISIBILITIES = ['unlisted', 'private', 'public'];
const channelPattern = /^UC[\w-]{22}$/;

function validateBatch(input) {
  const {channelId, description = '', visibility = 'unlisted', clips} = input || {};
  if (!channelPattern.test(channelId || '') || !Array.isArray(clips) || clips.length < 1 || clips.length > 8) {
    throw new AppError('Choose an upload channel and approve between one and eight clips.', 400, 'INVALID_UPLOAD_BATCH');
  }
  if (!VISIBILITIES.includes(visibility) || typeof description !== 'string' ||
      Buffer.byteLength(description) > 5000 || /[<>\u0000]/.test(description)) {
    throw new AppError('Choose a visibility and enter a description of up to 5,000 bytes without angle brackets.', 400, 'INVALID_UPLOAD_METADATA');
  }
  const selections = clips.map(clip => {
    const selection = validateClipDownload(clip);
    validateClipTitle(selection.title);
    return selection;
  });
  if (new Set(selections.map(clip => JSON.stringify(clip))).size !== selections.length) {
    throw new AppError('The batch contains duplicate clip selections.', 400, 'INVALID_UPLOAD_BATCH');
  }
  return {channelId, description, visibility, selections};
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id, state: job.state, channelId: job.channelId, visibility: job.visibility, description: job.description,
    clips: job.clips.map(({selection, state, video, error}) => ({title: selection.title, state, video, error})),
  };
}

export class YouTubeBatchUpload {
  constructor({directory, renderer, client, logger = () => {}}) {
    Object.assign(this, {directory, renderer, client, logger});
    this.active = null;
  }

  filename(channelId) {
    if (!channelPattern.test(channelId || '')) throw new AppError('Invalid upload channel.', 400, 'INVALID_UPLOAD_CHANNEL');
    return path.join(this.directory, channelId + '.json');
  }

  async load(channelId) {
    try {
      const jobs = JSON.parse(await readFile(this.filename(channelId), 'utf8'));
      if (!Array.isArray(jobs) || jobs.some(job => job.channelId !== channelId || !Array.isArray(job.clips))) throw new Error('Invalid upload history');
      return jobs;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new AppError('Upload history could not be read. Check the local upload history before retrying.', 500, 'UPLOAD_HISTORY_READ');
    }
  }

  async save(channelId, jobs) {
    await mkdir(this.directory, {recursive: true});
    const destination = this.filename(channelId);
    const temp = destination + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, JSON.stringify(jobs), {mode: 0o600, flag: 'wx'});
      await rename(temp, destination);
    } finally {await unlink(temp).catch(() => {});}
  }

  async status(channelId, id) {
    const jobs = await this.load(channelId);
    const job = id ? jobs.find(item => item.id === id) : jobs.at(-1);
    const state = publicJob(job);
    if (state?.state === 'running' && this.active?.jobId !== state.id) state.state = 'interrupted';
    return state;
  }

  async submit(channelId, input, getToken, retryId) {
    if (this.active) throw new AppError('An upload batch is already running.', 409, 'UPLOAD_BUSY');
    const lock = {jobId: null};
    this.active = lock;
    try {
      const jobs = await this.load(channelId);
      let job;
      if (retryId) {
        job = jobs.find(item => item.id === retryId);
        if (!job) throw new AppError('This upload batch was not found for the connected channel.', 404, 'UPLOAD_JOB_MISSING');
      } else {
        const batch = validateBatch(input);
        if (batch.channelId !== channelId) throw new AppError('The connected channel changed. Review the destination again.', 409, 'UPLOAD_CHANNEL_CHANGED');
        const id = createHash('sha256').update(JSON.stringify(batch)).digest('hex');
        job = jobs.find(item => item.id === id);
        if (!job) {
          job = {id, channelId, description: batch.description, visibility: batch.visibility, state: 'pending',
            clips: batch.selections.map(selection => ({selection, state: 'pending'}))};
          jobs.push(job);
        } else if (job.state !== 'complete') {
          lock.jobId = null;
          return {...publicJob(job), state: job.state === 'running' ? 'interrupted' : job.state};
        }
      }
      if (['complete', 'review'].includes(job.state)) return publicJob(job);
      lock.jobId = job.id;
      // Verify authorisation before rendering, including after reconnecting.
      await getToken();
      job.state = 'running';
      for (const clip of job.clips) if (!clip.video) {clip.state = 'pending'; delete clip.error;}
      await this.save(channelId, jobs);
      const snapshot = publicJob(job);
      lock.task = this.run(job, jobs, getToken).catch(error => {
        this.logger({event: 'youtube_upload_job_failed', code: error.code || 'UPLOAD_INTERNAL'});
      }).finally(() => {this.active = null;});
      return snapshot;
    } finally {if (!lock.task) this.active = null;}
  }

  async run(job, jobs, getToken) {
    const save = () => this.save(job.channelId, jobs);
    for (const clip of job.clips) {
      if (clip.video) continue;
      let prepared;
      let received;
      try {
        if (clip.session) {
          const status = await this.client.probe(clip.session, await getToken());
          received = status.result;
        }
        if (!received) {
          clip.state = 'preparing';
          // An incomplete prior session has no video. A new render may have different bytes.
          delete clip.session;
          await save();
          try {
            prepared = await this.renderer.prepare(clip.selection);
          } catch (error) {
            if (error.code !== 'SOURCE_DOWNLOAD_FORBIDDEN') throw error;
            clip.state = 'retrying';
            await save();
            this.logger({event: 'youtube_upload_source_retry', videoId: clip.selection.videoId, startSeconds: clip.selection.startSeconds});
            try {
              prepared = await this.renderer.prepare(clip.selection);
            } catch (retryError) {
              if (retryError.code === 'SOURCE_DOWNLOAD_FORBIDDEN') {
                throw new AppError('YouTube refused the source download again after one automatic retry. Use Retry remaining clips to try again.',
                  502, retryError.code);
              }
              throw retryError;
            }
          }
          const accessToken = await getToken();
          clip.session = await this.client.start({accessToken, title: clip.selection.title, description: job.description,
            visibility: job.visibility, filePath: prepared.filePath});
          clip.state = 'uploading';
          await save();
          received = await this.client.send(clip.session, prepared.filePath, accessToken);
        }
        // Keep the ID even when YouTube applies different settings. Never resend that clip.
        clip.video = received;
        delete clip.session;
        if (received.channelId !== job.channelId || received.visibility !== job.visibility) {
          clip.state = 'review';
          clip.error = 'YouTube returned a different or unconfirmed channel or visibility. Review the uploaded video in YouTube Studio before continuing.';
          job.state = 'review';
          await save();
          return;
        }
        clip.state = 'uploaded';
        await save();
      } catch (error) {
        if (error.safeToRestart) delete clip.session;
        clip.state = 'failed';
        clip.error = error instanceof AppError ? error.message : 'The upload could not be confirmed. Retry this batch to check its progress.';
        job.state = 'failed';
        await save();
        return;
      } finally {
        if (prepared) await prepared.cleanup().catch(() => this.logger({event: 'youtube_upload_cleanup_failed'}));
      }
    }
    job.state = 'complete';
    await save();
  }

  async close() {await this.active?.task;}
}
