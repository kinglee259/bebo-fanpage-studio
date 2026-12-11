'use strict';
// Lightweight post-check sanitizer for Fanpage captions (NEVER overrides Muse's built-in policy!)

const BANNED_PHRASES = [
  /\b(?:comment|drop|type)\s+(?:your\s+)?(?:answer|thoughts?|below|down\s+below)\b/gi,
  /\b(?:like\s+and\s+share|share\s+this|tag\s+a\s+friend|tag\s+someone|click\s+the\s+link)\b/gi,
  /\b(?:only\s+for\s+genius|99%\s+fail|type\s+amen|say\s+amen)\b/gi
];

const BANNED_TAGS = new Set(['#fyp', '#viral', '#xuhuong', '#trending', '#foryou', '#foryoupage', '#followme', '#likeforlike']);

function sanitizeCaption(raw) {
  const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';

  const tags = [];
  const bodyParts = [];
  for (const line of lines) {
    if (line.startsWith('#')) {
      for (const tok of line.split(/\s+/)) {
        if (/^#[A-Za-z0-9_]{2,30}$/.test(tok) && !BANNED_TAGS.has(tok.toLowerCase()) && !tags.includes(tok)) {
          tags.push(tok);
        }
      }
    } else {
      let clean = line;
      for (const rx of BANNED_PHRASES) clean = clean.replace(rx, '');
      // Extract inline hashtags if any
      clean = clean.replace(/#[A-Za-z0-9_]{2,30}/g, (m) => {
        if (!BANNED_TAGS.has(m.toLowerCase()) && !tags.includes(m)) tags.push(m);
        return '';
      });
      clean = clean.replace(/\s+/g, ' ').trim();
      if (clean) bodyParts.push(clean);
    }
  }

  let body = bodyParts.join(' ').replace(/\s+/g, ' ').trim();
  const words = body.split(' ').filter(Boolean);
  if (words.length > 14) {
    body = words.slice(0, 14).join(' ').replace(/[,;:\-]+$/, '');
    if (!/[.!?]$/.test(body)) body += '?';
  }
  const cleanTags = tags.slice(0, 3);
  return cleanTags.length ? `${body}\n${cleanTags.join(' ')}` : body;
}

module.exports = { sanitizeCaption };
