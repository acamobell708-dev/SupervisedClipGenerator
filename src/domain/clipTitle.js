import { SHORTS_DIMENSIONS, SHORTS_FOREGROUND_ZOOM } from './shortsLayout.js';
import { MAIN_PANEL_HEIGHT } from './lowerVideos.js';
import { AppError } from '../utils/AppError.js';

// Repair presentation/length locally rather than paying for another generation.
export function normalizeGeneratedTitle(value, fallback = '') {
  let text = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  try {const data = JSON.parse(text); if (typeof data?.title === 'string') text = data.title;} catch {}
  text = text.replace(/^```[^\n]*\n?/u, '').replace(/```$/u, '').trim();
  text = text.split(/\r?\n/u).find(line => line.trim()) || '';
  text = text.replace(/^\s*(?:title|clip title)\s*:\s*/iu, '');
  const clean = input => input.replace(/[\-–—]/gu, ' ').replace(/[^\p{L}\p{M}\p{N} '!?,.’]/gu, ' ')
    .replace(/\s+/gu, ' ').trim().replace(/^['’]+|['’]+$/gu, '').trim();
  const fit = input => {
    const words = clean(input).split(' ').filter(word => /[\p{L}\p{N}]/u.test(word) && word.length <= 20);
    const selected = [];
    for (const word of words) {
      if (selected.length === 7 || [...selected, word].join(' ').length > 64) break;
      selected.push(word);
    }
    return selected.join(' ').replace(/[ ,.!?]+$/u, '');
  };
  return validateClipTitle(fit(text) || fit(fallback));
}

export function validateClipTitle(value) {
  if (typeof value !== 'string' || value !== value.trim() || !value || value.length > 64 ||
      value.split(/[\s-]+/u).length > 7 || value.split(/\s+/u).some(word => word.length > 20) ||
      !/^[\p{L}\p{M}\p{N} '!?,.\-’]+$/u.test(value) || !/[\p{L}\p{N}]/u.test(value)) {
    throw new AppError('The AI title must be plain text, 1–7 words and at most 64 characters. Retry title generation.', 422, 'INVALID_CLIP_TITLE');
  }
  return value;
}

// Match the existing foreground fit/crop/overlay geometry without moving the picture.
export function titleAreaHeight(sourceWidth, sourceHeight, lowerVideo = false) {
  if (![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0)) return 160;
  const height = lowerVideo ? MAIN_PANEL_HEIGHT : SHORTS_DIMENSIONS.height;
  const zoomWidth = Math.round(SHORTS_DIMENSIONS.width * SHORTS_FOREGROUND_ZOOM / 2) * 2;
  const zoomHeight = Math.round((height - 160) * SHORTS_FOREGROUND_ZOOM / 2) * 2;
  const scale = Math.min(zoomWidth / sourceWidth, zoomHeight / sourceHeight);
  const foregroundHeight = Math.min(height - 160, Math.floor(sourceHeight * scale / 2) * 2);
  return Math.floor(160 + (height - 160 - foregroundHeight) / 2);
}

// Conservative Arial Bold advances, including allowance for wide Unicode glyphs.
function textWidthEm(text) {
  return [...text.normalize('NFD')].reduce((width, character) => {
    if (/\p{M}/u.test(character)) return width;
    if (character === ' ') return width + 0.34;
    if (/[ilI.,'!?�]/u.test(character)) return width + 0.34;
    if (/[MWm]/u.test(character)) return width + 1;
    if (character === 'w') return width + 0.88;
    if (/[A-Z]/u.test(character)) return width + 0.78;
    if (/[a-z0-9-]/u.test(character)) return width + 0.65;
    return width + 1.1;
  }, 0);
}

export function fitTitleLayout(value, areaHeight = 160) {
  const title = validateClipTitle(value);
  const height = Number.isFinite(areaHeight) ? Math.max(160, Math.min(640, areaHeight)) : 160;
  const words = title.split(/\s+/u);
  let best;
  const consider = lines => {
    const widest = Math.max(...lines.map(textWidthEm));
    const size = Math.floor(Math.min(620 / widest, (height - 48) / (lines.length * 1.25)));
    const imbalance = Math.max(...lines.map(textWidthEm)) - Math.min(...lines.map(textWidthEm));
    if (!best || size > best.size || (size === best.size && (lines.length < best.lines.length ||
        (lines.length === best.lines.length && imbalance < best.imbalance)))) best = {lines, size, imbalance};
  };
  consider([title]);
  for (let first = 1; first < words.length; first++) {
    consider([words.slice(0, first).join(' '), words.slice(first).join(' ')]);
    for (let second = first + 1; second < words.length; second++) {
      consider([words.slice(0, first).join(' '), words.slice(first, second).join(' '), words.slice(second).join(' ')]);
    }
  }
  return {lines: best.lines, fontSize: best.size, areaHeight: height};
}

export function buildTitleAss(value, {areaHeight = 160} = {}) {
  const {lines, fontSize: size, areaHeight: height} = fitTitleLayout(value, areaHeight);
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Title,Arial,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(size * 0.04))},1,5,40,40,24,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 1,0:00:00.00,1:00:00.00,Title,,0,0,0,,{\\an5\\pos(360,${height / 2})}${lines.join('\\N')}
`;
}
