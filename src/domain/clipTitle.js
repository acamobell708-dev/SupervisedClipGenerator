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

export function buildTitleAss(value) {
  const title = validateClipTitle(value);
  const words = title.split(' ');
  let lines = [title];
  if (title.length > 28 && words.length > 1) {
    let split = 1;
    for (let i = 2; i < words.length; i++) {
      if (Math.abs(words.slice(0, i).join(' ').length - title.length / 2) < Math.abs(words.slice(0, split).join(' ').length - title.length / 2)) split = i;
    }
    lines = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
  }
  const size = Math.min(42, Math.floor(610 / (Math.max(...lines.map(line => line.length)) * 0.7)));
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 2
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Title,Arial,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,8,50,50,35,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 1,0:00:00.00,1:00:00.00,Title,,0,0,0,,${lines.join('\\N')}
`;
}
