import test from 'node:test';
import assert from 'node:assert/strict';
import { exportProcessError } from '../src/services/exportProcessError.js';
import { YtDlpClient } from '../src/services/ytDlpClient.js';

test('download process errors distinguish certificate trust and tool failures without signed URLs', () => {
  assert.equal(exportProcessError('yt-dlp', 'SSL CERTIFICATE_VERIFY_FAILED unable to get local issuer certificate').code, 'DOWNLOAD_CERTIFICATE_FAILED');
  assert.equal(exportProcessError('yt-dlp', 'ffmpeg not found').code, 'DOWNLOAD_TOOL_MISSING');
  const error = exportProcessError('yt-dlp', 'ERROR: HTTP 403 at https://example.com?signature=secret');
  assert.equal(error.code, 'DOWNLOAD_FAILED');
  assert.match(error.message, /yt-dlp.*HTTP 403/);
  assert.doesNotMatch(error.message, /signature|secret/);
  const sourceError = exportProcessError('yt-dlp', '[https] HTTP error 403 Forbidden\nServer returned 403 Forbidden (access denied)', {sourceDownload: true});
  assert.equal(sourceError.code, 'SOURCE_DOWNLOAD_FORBIDDEN');
  assert.ok(exportProcessError('ffmpeg', 'x'.repeat(10000)).message.length < 500);
});

test('metadata and comment lookups use system trust without disabling certificate verification', async () => {
  const calls = [];
  const client = new YtDlpClient({run: async (_binary, args) => {calls.push(args); return JSON.stringify({duration: 90, comments: []});}});
  await client.getVideo('M7lc1UVf-VE');
  await client.getTopComments('M7lc1UVf-VE');
  for (const args of calls) {
    assert.equal(args[args.indexOf('--compat-options') + 1], 'no-certifi');
    assert.ok(!args.includes('--no-check-certificates'));
  }
});
