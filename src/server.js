import { YouTubeOAuth } from './auth/youtubeOAuth.js';
import { YouTubeUploadClient } from './services/youtubeUploadClient.js';
import { YouTubeBatchUpload } from './services/youtubeBatchUpload.js';
import { IntroService } from './services/introService.js';
import { CategoryVideosService } from './services/categoryVideosService.js';
import { VideoDiscoveryService } from './services/videoDiscoveryService.js';
import { SponsorBlockClient } from './services/sponsorBlockClient.js';
import { OpenAIClient } from './ai/openAI.js';
import { ClipTitleService } from './services/clipTitleService.js';
import { config } from './config.js';
import path from 'node:path';
import tls from 'node:tls';
import { createApp } from './app.js';
import { YtDlpClient } from './services/ytDlpClient.js';
import { YouTubeCommentsClient } from './services/youtubeCommentsClient.js';
import { ClipDiscoveryService } from './services/clipDiscoveryService.js';
import { ClipDownloadService } from './services/clipDownloadService.js';
import { LocalSubtitleService } from './services/localSubtitleService.js';
import { TapeSlowdownService } from './services/tapeSlowdownService.js';
import { ShortsExportService } from './services/shortsExportService.js';
import { LowerVideoLibrary } from './services/lowerVideoLibrary.js';
import { BackgroundMusicService } from './services/backgroundMusicService.js';
import { SmartEndingService } from './services/smartEndingService.js';
import { AudioExcerptService } from './services/audioExcerptService.js';
import { TranscriptionWorker } from './services/transcriptionWorker.js';

// Include certificates trusted by the OS while keeping Node's existing roots.
if (tls.getCACertificates && tls.setDefaultCACertificates) {
  tls.setDefaultCACertificates([...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])]);
}

const ytDlpClient = new YtDlpClient({binary: config.ytDlpPath, timeoutMs: config.ytDlpTimeoutMs});
const commentsClient = new YouTubeCommentsClient({apiKey:config.youtubeApiKey, sampleLimit:config.commentSampleLimit});
const ffmpegPath = /^ffmpeg(?:\.exe)?$/i.test(config.ffmpegPath) ? config.ffmpegPath : path.resolve(config.ffmpegPath);
const worker = new TranscriptionWorker({pythonPath: config.subtitlePythonPath, model: config.whisperModel,
  language: config.whisperLanguage, timeoutMs: config.subtitleTimeoutMs});
const subtitleService = new LocalSubtitleService({pythonPath: config.subtitlePythonPath, ffmpegPath,
  model: config.whisperModel, language: config.whisperLanguage, timeoutMs: config.subtitleTimeoutMs, worker});
const tapeService = new TapeSlowdownService({ffmpegPath, ffprobePath: config.ffprobePath, pythonPath: config.subtitlePythonPath});
const shortsService = new ShortsExportService({ffmpegPath});
const lowerVideoLibrary = new LowerVideoLibrary({directory: config.lowerVideosDirectory, ffmpegPath, ffprobePath: config.ffprobePath});
const backgroundMusicService = new BackgroundMusicService({directory: config.backgroundMusicDirectory, ffmpegPath, ffprobePath: config.ffprobePath, tapeService});
const introService = new IntroService({directory: config.introDirectory, ffmpegPath, ffprobePath: config.ffprobePath});
const downloadService = new ClipDownloadService({binary: config.ytDlpPath, ffmpegPath, ffprobePath: config.ffprobePath, subtitleService, tapeService, shortsService, lowerVideoLibrary, backgroundMusicService, introService});
const audioService = new AudioExcerptService({ytDlpClient, binary: config.ytDlpPath, ffmpegPath});
const logger = timing => console.info(JSON.stringify(timing));
const smartEndingService = new SmartEndingService({audioService, subtitleService, timeoutMs: config.endingCheckTimeoutMs, logger});
const service = new ClipDiscoveryService({ytDlpClient, commentsClient, smartEndingService, sponsorBlockClient: new SponsorBlockClient(),
  analysisTimeoutMs: config.analysisTimeoutMs, commentTimeoutMs: config.commentTimeoutMs, commentFetchTimeoutMs: config.commentFetchTimeoutMs, logger});
const clipTitleService = new ClipTitleService({ai: new OpenAIClient(), downloadService, subtitleService, model: config.openAIModel});
const videoDiscoveryService = new VideoDiscoveryService({apiKey: config.youtubeApiKey});
const categoryVideosService = new CategoryVideosService({discoveryService: videoDiscoveryService});
const youtubeOAuth = new YouTubeOAuth({
  clientId: config.googleOAuthClientId, clientSecret: config.googleOAuthClientSecret,
  redirectUri: config.googleOAuthRedirectUri || 'http://localhost:' + config.port + '/auth/google/callback',
  sessionSecret: config.sessionSecret,
});
const youtubeBatches = new YouTubeBatchUpload({
  directory: path.resolve('.local/youtube-uploads'), renderer: downloadService, client: new YouTubeUploadClient(), logger,
});
const app = createApp({service, downloadService, lowerVideoLibrary, backgroundMusicService, smartEndingService, clipTitleService, categoryVideosService, videoDiscoveryService, youtubeOAuth, youtubeBatches, config, logger});
const server = app.listen(config.port, '127.0.0.1', () => {
  console.log(`SupervisedClipGenerator is running at http://localhost:${config.port}`);
  console.log('Keyless public replay discovery via yt-dlp; optional YouTube Data API for public comments.');
  worker.warm({signal: AbortSignal.timeout(20000)}).catch(() => console.info('Local speech worker is not ready; ending checks will keep labelled estimates until subtitle setup is available.'));
});
for (const signal of ['SIGINT','SIGTERM']) {
  process.once(signal, () => {service.close(); worker.close(); server.close(async () => {await Promise.all([app.locals.preparedClips.close(), youtubeBatches.close()]); process.exit(0);});});
}
