import path from 'node:path';
import { AppError } from '../utils/AppError.js';

export function exportProcessError(binary, stderr, {sourceDownload = false} = {}) {
  const text = String(stderr);
  if (/CERTIFICATE_VERIFY_FAILED|unable to get local issuer certificate/i.test(text)) {
    return new AppError('The downloader could not verify the remote certificate. Check the system certificate trust and any HTTPS-inspecting proxy or security software.', 502, 'DOWNLOAD_CERTIFICATE_FAILED');
  }
  if (/ffmpeg.*(not found|not installed|could not find)/i.test(text)) return new AppError('FFmpeg is unavailable. Install it or set FFMPEG_PATH, then restart the app.', 503, 'DOWNLOAD_TOOL_MISSING');
  if (sourceDownload && /\b(?:HTTP(?:\s+Error)?|Server returned)\s*:?\s*403\b/i.test(text)) {
    return new AppError('YouTube refused the source download (HTTP 403).', 502, 'SOURCE_DOWNLOAD_FORBIDDEN');
  }
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '').replace(/https?:\/\/\S+/g, '[url]').replace(/[\r\n]+/g, ' ').trim();
  const detail = clean.slice(-350);
  return new AppError(`${path.basename(binary)} failed while preparing the clip.${detail ? ` Tool output: ${detail}` : ' The tool provided no error details.'}`, 502, 'DOWNLOAD_FAILED');
}
