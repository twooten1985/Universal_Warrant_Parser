/**
 * One rule for every name this app writes to disk (zip workspace, media cache,
 * Apple extraction). Windows cannot store < > : " | ? * or control characters,
 * names ending in a dot or space, or reserved device names such as CON or LPT1.
 * iCloud mail names carry times like 10:00:00, which is why the cache failed.
 * The original name is always kept in the case record; only the disk copy changes.
 * electron/apple/winpath.cjs is the same rule for the CommonJS Apple importer.
 */
import crypto from 'crypto';
import path from 'path';

export const WINDOWS_ILLEGAL = /[<>:"|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** One path segment, safe on Windows. Empty, "." and ".." become "_blank". */
export function safeWindowsSegment(part: string, maxBytes = 160): string {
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

/** A relative path (either slash) made of safe segments. "." and ".." are dropped. */
export function safeWindowsRelative(rel: string): string {
  const out: string[] = [];
  const parts = String(rel || '').replace(/\\/g, '/').split('/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || part === '.' || part === '..') continue;
    out.push(safeWindowsSegment(part));
  }
  return out.join('/');
}
