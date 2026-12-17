import { open } from 'node:fs/promises';
import { AppError } from '../utils/AppError.js';

const MAX_BYTES = 50 * 1024 * 1024;

// The fetch client creates the MP4 download/ZIP itself. Deliver bytes without
// asking the browser to treat this POST response as a media-player download.
export async function transferClip(filePath, response, {signal, onReady = () => {}} = {}) {
  signal?.throwIfAborted();
  const file = await open(filePath, 'r');
  let bytes;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0) throw new AppError('No playable clip was produced.', 502, 'EMPTY_CLIP');
    if (info.size > MAX_BYTES) throw new AppError('The clip exceeds the 50 MB download limit.', 413, 'CLIP_TOO_LARGE');
    // Bound allocation even if the file changes unexpectedly while being read.
    bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new AppError('The prepared clip changed before transfer. Please retry.', 502, 'CLIP_TRANSFER_INCOMPLETE');
      offset += bytesRead;
    }
  } finally {await file.close();}
  signal?.throwIfAborted();
  onReady(bytes.length);
  response.set({'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
  await new Promise((resolve, reject) => {
    const cleanup = () => {response.off('finish', finish); response.off('close', close); response.off('error', error);};
    const finish = () => {cleanup(); resolve();};
    const close = () => {cleanup(); reject(new AppError('The client connection closed during clip transfer.', 499, 'CLIP_TRANSFER_ABORTED'));};
    const error = err => {cleanup(); reject(err);};
    response.once('finish', finish);
    response.once('close', close);
    response.once('error', error);
    response.end(bytes);
  });
  return bytes.length;
}
