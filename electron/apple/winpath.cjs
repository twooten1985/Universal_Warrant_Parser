'use strict';
// Same rule as src/lib/winPath.ts, for the CommonJS Apple importer.
// Windows cannot store < > : " | ? * or control characters, trailing dots or spaces,
// or reserved device names. iCloud names carry times like 10:00:00.
const crypto = require('crypto');
const path = require('path');

const WINDOWS_ILLEGAL = /[<>:"|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function safeWindowsSegment(part, maxBytes = 160) {
  let safe = String(part || '').replace(WINDOWS_ILLEGAL, '_').replace(/[. ]+$/g, '');
  if (!safe || safe === '.' || safe === '..') safe = '_blank';
  const stem = safe.replace(/\.[^.]+$/, '');
  if (RESERVED.test(stem)) safe = `_${safe}`;
  if (Buffer.byteLength(safe) > maxBytes) {
    const ext = path.posix.extname(safe).slice(0, 20);
    const hash = crypto.createHash('sha1').update(String(part)).digest('hex').slice(0, 8);
    safe = `${safe.slice(0, 120)}_${hash}${ext}`;
  }
  return safe;
}

function safeWindowsRelative(rel) {
  const out = [];
  for (const part of String(rel || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.' || part === '..') continue;
    out.push(safeWindowsSegment(part));
  }
  return out.join('/');
}

module.exports = { WINDOWS_ILLEGAL, safeWindowsSegment, safeWindowsRelative };
