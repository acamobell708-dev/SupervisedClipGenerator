import express from 'express';
import { rateLimit } from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoFixture } from './services/demoFixture.js';
import { AppError } from './utils/AppError.js';
import { validateClipDownload } from './services/clipDownloadService.js';
import { validateCategoryRequest } from './services/categoryVideosService.js';
import { validateKeyword, validateDiscoveryPeriod } from './domain/videoSearch.js';
import { errorDiagnostic } from './utils/errorDiagnostic.js';
import { transferClip } from './services/clipTransfer.js';
import { PreparedClipStore } from './services/preparedClipStore.js';
import { registerYouTubeUploadRoutes } from './routes/youtubeUploadRoutes.js';

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

export function createApp({service, downloadService, lowerVideoLibrary, backgroundMusicService, smartEndingService, clipTitleService, categoryVideosService, videoDiscoveryService, youtubeOAuth, youtubeBatches, config, logger = () => {}}) {
  const app = express();
  const preparedClips = new PreparedClipStore({logger});
  app.locals.preparedClips = preparedClips;
  app.disable('x-powered-by');
  app.use('/api', rateLimit({windowMs: 60_000, limit: 60, standardHeaders:'draft-7', legacyHeaders:false}));
  app.use('/api/youtube/uploads', express.json({limit:'40kb'}));
  app.use(express.json({limit:'8kb'}));
  registerYouTubeUploadRoutes(app, {oauth: youtubeOAuth, batches: youtubeBatches, logger});
  app.get('/api/health', (_req,res) => res.json({
    status:'ok', mode:'localhost',
    keylessDiscovery:true,
    officialCommentApiConfigured: Boolean(config.youtubeApiKey),
    ytDlpExecutable:config.ytDlpPath,
  }));
  app.get('/api/demo', (req,res,next) => {
    if (req.query.smartEnding !== undefined && !['true','false'].includes(req.query.smartEnding)) {
      return next(new AppError('smartEnding must be true or false.',400,'INVALID_SMART_ENDING_OPTION'));
    }
    res.json(demoFixture({smartEnding: req.query.smartEnding !== 'false'}));
  });
  app.get('/api/lower-videos', async (_req,res,next) => {
    try {
      if (!lowerVideoLibrary) throw new AppError('Lower videos are unavailable. Restart the app.', 503, 'LOWER_VIDEO_UNAVAILABLE');
      res.set('Cache-Control', 'no-store').json(await lowerVideoLibrary.catalogue());
    } catch (error) { next(error); }
  });
  app.get('/api/discovery/categories/:category', rateLimit({windowMs: 60000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false}), async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (Object.keys(req.query).some(key => key !== 'days')) throw new AppError('Only the days query parameter is supported.', 400, 'INVALID_PERIOD');
      validateCategoryRequest(req.params.category, req.query.days);
      if (!categoryVideosService) throw new AppError('Category discovery is unavailable. Restart the app.', 503, 'DISCOVERY_UNAVAILABLE');
      const result = await categoryVideosService.list(req.params.category, req.query.days, {signal: controller.signal});
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.get('/api/discovery/search', rateLimit({windowMs: 60000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false}), async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (Object.keys(req.query).some(key => !['q', 'days'].includes(key))) throw new AppError('Only q and days query parameters are supported.', 400, 'INVALID_SEARCH');
      const query = validateKeyword(req.query.q);
      validateDiscoveryPeriod(req.query.days);
      if (!videoDiscoveryService) throw new AppError('Video search is unavailable. Restart the app.', 503, 'DISCOVERY_UNAVAILABLE');
      const result = await videoDiscoveryService.search(query, req.query.days, {signal: controller.signal});
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.get('/api/background-music', async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (!backgroundMusicService) throw new AppError('Background music is unavailable. Restart the app.', 503, 'MUSIC_UNAVAILABLE');
      const catalogue = await backgroundMusicService.catalogue(controller.signal);
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(catalogue);
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.post('/api/clips/title', rateLimit({windowMs: 60000, limit: 12, standardHeaders: 'draft-7', legacyHeaders: false}), async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (!clipTitleService) throw new AppError('AI titles are unavailable. Restart the app.', 503, 'TITLE_UNAVAILABLE');
      const title = await clipTitleService.generate(req.body, {signal: controller.signal});
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json({title});
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.post('/api/analyse', async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (typeof req.body?.url !== 'string') throw new AppError('Supply a YouTube video URL in the url field.',400,'INVALID_URL');
      if (req.body.smartEnding !== undefined && typeof req.body.smartEnding !== 'boolean') throw new AppError('smartEnding must be true or false.',400,'INVALID_SMART_ENDING_OPTION');
      const result = await service.analyse(req.body.url, {smartEnding: req.body.smartEnding ?? true, signal: controller.signal});
      if (!controller.signal.aborted) {
        if (result.timings) res.set('Server-Timing', Object.entries(result.timings).filter(([, value]) => Number.isFinite(value)).map(([name,value]) => `${name};dur=${value}`).join(', '));
        res.set('Cache-Control', 'no-store').json(result);
      }
    } catch(error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.post('/api/clips/refine-ending', rateLimit({windowMs: 60000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false}), async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      if (!smartEndingService) throw new AppError('Ending checks are unavailable. Restart the app.', 503, 'ENDING_CHECK_UNAVAILABLE');
      const result = await smartEndingService.refineToken(req.body?.token, {signal: controller.signal});
      if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(result);
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  for (const method of ['get','post']) app[method]('/api/analyses/:token/comments', async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => {if (!res.writableFinished) controller.abort();};
    res.once('close', onClose);
    try {
      const patch = await service.commentsFor(req.params.token, {retry: method === 'post', signal: controller.signal});
      if (!controller.signal.aborted) res.status(patch.commentsStatus.state === 'loading' ? 202 : 200).set('Cache-Control','no-store').json(patch);
    } catch (error) {if (!res.destroyed) next(error);}
    finally {res.off('close', onClose);}
  });
  app.post('/api/clips/download', async (req,res,next) => {
    const controller = new AbortController();
    const onClose = () => { if (!res.writableFinished) controller.abort(); };
    res.once('close', onClose);
    let clip, selection, retained = false, transferLease;
    let stage = 'validation';
    const started = performance.now();
    try {
      selection = validateClipDownload(req.body);
      logger({event: 'download_started', videoId: selection.videoId, startSeconds: selection.startSeconds, endSeconds: selection.endSeconds});
      stage = 'preparation';
      if (!downloadService) throw new AppError('Test downloads are unavailable. Restart the app.', 503, 'DOWNLOAD_UNAVAILABLE');
      clip = await downloadService.prepare(selection, {signal: controller.signal});
      if (controller.signal.aborted) return;
      if (req.get('X-Clip-Recovery') === 'true') {
        const token = await preparedClips.add(clip);
        retained = true;
        transferLease = preparedClips.acquire(token);
        res.set('X-Clip-Recovery-URL', `/api/clips/prepared/${token}`);
      }
      stage = 'file-read';
      res.set('Cache-Control', 'no-store');
      if (clip.lowerVideo) res.set('X-Lower-Video', encodeURIComponent(JSON.stringify(clip.lowerVideo)));
      if (clip.intro) res.set('X-Clip-Intro', encodeURIComponent(JSON.stringify(clip.intro)));
      if (clip.backgroundMusic) res.set('X-Background-Music', encodeURIComponent(JSON.stringify(clip.backgroundMusic)));
      const bytesSent = await transferClip(clip.filePath, res, {signal: controller.signal, onReady: bytes => {
        stage = 'transfer';
        logger({event: 'download_prepared', videoId: selection.videoId, expectedBytes: bytes,
          preparationMs: Math.round(performance.now() - started)});
      }});
      logger({event: 'download_complete', videoId: selection.videoId, bytesSent, totalMs: Math.round(performance.now() - started)});
    } catch (error) {
      logger({event: 'download_failed', stage, videoId: selection?.videoId, startSeconds: selection?.startSeconds,
        endSeconds: selection?.endSeconds, cancelled: controller.signal.aborted, headersSent: res.headersSent,
        responseFinished: res.writableFinished, totalMs: Math.round(performance.now() - started), ...errorDiagnostic(error)});
      if (!res.headersSent && !res.destroyed) next(error);
    } finally {
      res.off('close', onClose);
      if (transferLease) await transferLease.release();
      if (clip && !retained) await clip.cleanup();
    }
  });
  app.get('/api/clips/prepared/:token', async (req,res,next) => {
    let lease;
    try {
      lease = preparedClips.acquire(req.params.token);
      res.set('Cache-Control', 'no-store');
      await new Promise((resolve, reject) => res.download(lease.clip.filePath, lease.clip.filename, error => error ? reject(error) : resolve()));
      logger({event: 'prepared_clip_download_complete'});
    } catch (error) {
      logger({event: 'prepared_clip_download_failed', ...errorDiagnostic(error)});
      if (!res.headersSent && !res.destroyed) next(error);
    } finally {if (lease) await lease.release();}
  });
  app.use(express.static(publicDir, {
    index: 'index.html', fallthrough: true,
    setHeaders(response, filePath) {
      const relativePath = path.relative(publicDir, filePath);
      if (relativePath === 'index.html' || relativePath === path.join('assets', 'app.js')) {
        // The local build overwrites this filename on restart.
        response.setHeader('Cache-Control', 'no-store');
      }
    },
  }));
  app.use('/api', (_req,res) => res.status(404).json({error:'API route not found.',code:'NOT_FOUND'}));
  app.use((error,req,res,_next) => {
    if (req.path.startsWith('/api')) {
      const status = error instanceof AppError ? error.status : 500;
      res.status(status).json({error: status===500?'Unexpected server error.':error.message, code:error.code || 'INTERNAL_ERROR'});
      return;
    }
    res.status(500).send('Server error');
  });
  return app;
}
