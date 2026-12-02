/**
 * What a path on disk really is, before the app hashes, extracts or lists it.
 * Google warrant exports are named like account.id.Product.Category_001 with no
 * extension. Depending on how the return was unpacked, that name is a folder
 * (already extracted), a zip without ".zip", or a split part (_001.001).
 * beta.25 asked the hash route for those names as if they were files and got 404s.
 */
import fs from 'fs';

export type PathKind = 'file' | 'directory' | 'missing' | 'other';

export function pathKind(target: string): PathKind {
  if (!target) return 'missing';
  try {
    const st = fs.statSync(target);
    if (st.isFile()) return 'file';
    if (st.isDirectory()) return 'directory';
    return 'other';
  } catch {
    return 'missing';
  }
}

/** A zip by its first bytes (local file header, or an empty archive), whatever its name. */
export function isZipByMagic(target: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(target, 'r');
    const head = Buffer.alloc(4);
    const n = fs.readSync(fd, head, 0, 4, 0);
    if (n < 4) return false;
    return head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 0x03 && head[3] === 0x04) || (head[2] === 0x05 && head[3] === 0x06));
  } catch {
    return false;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/**
 * True when a name has no ordinary file extension, so a zip header means a zip
 * saved without ".zip" (Google: account.id.Drive.DriveFiles_001). Names with a short
 * extension such as .docx, .xlsx or .apk are zip-based formats and stay files.
 */
export function lacksFileExtension(name: string): boolean {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return true;
  const ext = base.slice(dot);
  return !/^\.[a-z0-9]{1,8}$/i.test(ext) || /_\d{3}$/.test(base);
}

/** A zip that was saved without its extension. */
export function isExtensionlessZip(target: string): boolean {
  return !/\.zip$/i.test(target) && lacksFileExtension(target) && isZipByMagic(target);
}

/** File count and byte total of a folder, without reading file contents. Stops at maxFiles. */
export function folderSummary(dir: string, maxFiles = 200000): { files: number; bytes: number; truncated: boolean } {
  let files = 0;
  let bytes = 0;
  let truncated = false;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop() as string;
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of ents) {
      const abs = `${current}${current.endsWith('/') || current.endsWith('\\') ? '' : (process.platform === 'win32' ? '\\' : '/')}${ent.name}`;
      if (ent.isDirectory()) stack.push(abs);
      else if (ent.isFile()) {
        files += 1;
        try { bytes += fs.statSync(abs).size; } catch { /* unreadable entry */ }
        if (files >= maxFiles) {
          truncated = true;
          return { files, bytes, truncated };
        }
      }
    }
  }
  return { files, bytes, truncated };
}
