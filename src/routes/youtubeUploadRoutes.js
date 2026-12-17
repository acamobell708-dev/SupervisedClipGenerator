import { AppError } from '../utils/AppError.js';
import { COOKIE_OPTIONS, SESSION_COOKIE, STATE_COOKIE, readCookie, sessionId, signSession } from '../auth/youtubeCookies.js';

export function registerYouTubeUploadRoutes(app, {oauth, batches, logger}) {
  const idFor = request => sessionId(request, oauth?.sessionSecret);
  function checkHost(request) {
    if (!oauth?.configured) throw new AppError('Configure Google OAuth to connect YouTube.', 503, 'UPLOAD_AUTH_CONFIG');
    if (request.get('host') !== new URL(oauth.origin).host) {
      throw new AppError('Open the app at ' + oauth.origin + ' to use the configured YouTube connection.', 403, 'UPLOAD_ORIGIN');
    }
  }
  function checkOrigin(request) {
    checkHost(request);
    if (request.get('origin') !== oauth.origin) throw new AppError('The upload must be started from this app.', 403, 'UPLOAD_ORIGIN');
  }
  function requireChannel(request) {
    checkHost(request);
    const id = idFor(request);
    const session = oauth.session(id);
    if (!session) throw new AppError('Connect your YouTube channel first.', 401, 'UPLOAD_AUTH_REQUIRED');
    return {channelId: session.channel.id, getToken: () => oauth.accessToken(id)};
  }
  const noCache = response => response.set('Cache-Control', 'no-store');

  app.get('/api/youtube/connection', (request, response) => {
    const session = oauth?.session(idFor(request));
    noCache(response).json({configured: Boolean(oauth?.configured), channel: session?.channel || null, origin: oauth?.origin});
  });

  app.get('/auth/google/start', (request, response) => {
    checkHost(request);
    const {url, state, maxAge} = oauth.begin();
    noCache(response).cookie(STATE_COOKIE, state, {...COOKIE_OPTIONS, path: '/auth/google', maxAge}).redirect(url);
  });

  app.get('/auth/google/callback', async (request, response) => {
    noCache(response).clearCookie(STATE_COOKIE, {...COOKIE_OPTIONS, path: '/auth/google'});
    response.set('Referrer-Policy', 'no-referrer');
    try {
      checkHost(request);
      const {id, maxAge} = await oauth.complete({code: request.query.code, state: request.query.state,
        expectedState: readCookie(request, STATE_COOKIE), previousId: idFor(request)});
      response.cookie(SESSION_COOKIE, signSession(id, oauth.sessionSecret), {...COOKIE_OPTIONS, maxAge})
        .type('text').send('YouTube connected. Close this tab and return to the clip workspace.');
    } catch (error) {
      logger({event: 'youtube_connection_failed', code: error.code || 'UPLOAD_AUTH_FAILED'});
      const message = error instanceof AppError ? error.message : 'Unable to connect to YouTube. Check the Google OAuth configuration and retry.';
      response.status(400).type('text').send(message);
    }
  });

  app.post('/api/youtube/disconnect', (request, response) => {
    checkOrigin(request);
    if (batches.active) throw new AppError('Wait for the current batch to finish before disconnecting.', 409, 'UPLOAD_BUSY');
    oauth.disconnect(idFor(request));
    noCache(response).clearCookie(SESSION_COOKIE, COOKIE_OPTIONS).json({connected: false});
  });

  app.get('/api/youtube/uploads', async (request, response) => {
    const {channelId} = requireChannel(request);
    const id = request.query.id;
    if (id !== undefined && !/^[a-f0-9]{64}$/.test(typeof id === 'string' ? id : '')) throw new AppError('Invalid upload batch ID.', 400, 'UPLOAD_JOB_INVALID');
    noCache(response).json({job: await batches.status(channelId, id)});
  });

  app.post('/api/youtube/uploads', async (request, response) => {
    checkOrigin(request);
    const {channelId, getToken} = requireChannel(request);
    noCache(response).status(202).json({job: await batches.submit(channelId, request.body, getToken)});
  });

  app.post('/api/youtube/uploads/:id/retry', async (request, response) => {
    checkOrigin(request);
    const {channelId, getToken} = requireChannel(request);
    noCache(response).status(202).json({job: await batches.submit(channelId, null, getToken, request.params.id)});
  });
}
