/**
 * Every place the app writes evidence copies to disk uses the same Windows-safe
 * names: the media cache, the zip workspace, and both Apple zip extractors.
 * iCloud mail names carry times such as 10:00:00; a colon cannot be stored on Windows.
 * Synthetic names only.
 * Run: npx tsx scripts/verify-windows-paths.ts
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { cacheMediaFile } from '../src/lib/caseDatabase';
import { diskRelative, extractZipToWorkspace } from '../src/lib/zipWorkspace';
import { safeWindowsRelative, safeWindowsSegment } from '../src/lib/winPath';

const require = createRequire(import.meta.url);
const archiver = require('archiver');
const cjs = require('../electron/apple/winpath.cjs');
const core = require('../electron/apple/core.cjs');
const backup = require('../electron/apple/backup.cjs');

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

const ILLEGAL = /[<>:"|?*\u0000-\u001f]/;
function walk(dir: string, out: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}
function assertSafeTree(root: string, label: string) {
  const files = walk(root);
  assert(files.length > 0, `${label}: nothing was written`);
  for (const file of files) {
    const rel = path.relative(root, file);
    for (const seg of rel.split(path.sep)) {
      assert(!ILLEGAL.test(seg), `${label}: illegal Windows character in ${seg}`);
      assert(!/[. ]$/.test(seg), `${label}: trailing dot or space in ${seg}`);
      assert(!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(seg), `${label}: reserved name ${seg}`);
    }
  }
}

const names = [
  'mail/MAIL/INBOX/2026-09-01T10:00:00-0001.eml',
  'Notes/what? "quoted" <tag> | pipe*.txt',
  'Drive/con.txt',
  'Drive/trailing dot.',
  'Drive/aux',
  `Drive/${'x'.repeat(300)}.jpg`,
];

// The TypeScript and CommonJS rules must agree, and diskRelative must use the same segments.
for (const name of names) {
  const ts = safeWindowsRelative(name);
  assert(ts === cjs.safeWindowsRelative(name), `winPath.ts and winpath.cjs differ for ${name}`);
  for (const seg of ts.split('/')) assert(!ILLEGAL.test(seg), `unsafe segment ${seg}`);
  const disk = diskRelative(name);
  if (disk.length <= 180) assert(disk === ts, `diskRelative differs for ${name}: ${disk} vs ${ts}`);
}
assert(safeWindowsSegment('10:00:00') === '10_00_00', 'colon becomes underscore');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-winpath-'));

// 1. Media cache (beta.25 wrote the colon straight through and failed with ENOENT on Windows).
const cacheRoot = path.join(root, 'media-cache');
const written = cacheMediaFile(cacheRoot, 'case-synthetic', names[0], Buffer.from('synthetic eml'));
assert(fs.existsSync(written), 'media cache file exists');
assert(!ILLEGAL.test(path.basename(written)), `media cache name still has an illegal character: ${path.basename(written)}`);
assert(path.basename(written) === '2026-09-01T10_00_00-0001.eml', `media cache name ${path.basename(written)}`);
assertSafeTree(cacheRoot, 'media cache');

// 2. A synthetic iCloud-style zip through all three extractors.
const zipPath = path.join(root, 'synthetic-icloud.zip');
await new Promise<void>((resolve, reject) => {
  const out = fs.createWriteStream(zipPath);
  const zip = archiver('zip', { zlib: { level: 1 } });
  out.on('close', () => resolve());
  zip.on('error', reject);
  zip.pipe(out);
  for (const name of names) zip.append(Buffer.from(`synthetic ${name}`), { name: `icloud/${name}` });
  zip.finalize();
});

const ws = await extractZipToWorkspace(zipPath, path.join(root, 'zipwork'));
assert(ws.entries.length === names.length, `zip workspace extracted ${ws.entries.length} of ${names.length} (failed: ${JSON.stringify(ws.failed)})`);
assertSafeTree(path.join(ws.dir, 'x'), 'zip workspace');
assert(ws.entries.some(entry => entry.rel.includes('10:00:00')), 'zip workspace keeps the original name for the examiner');

const coreOut = path.join(root, 'apple-core');
const coreFiles: string[] = await core.extractZip(zipPath, coreOut);
assert(coreFiles.length === names.length, `Apple core extractZip wrote ${coreFiles.length} of ${names.length}`);
assertSafeTree(coreOut, 'Apple core extractZip');

const backupOut = path.join(root, 'apple-backup');
await backup.extractZipBackup(zipPath, 'icloud', backupOut, () => {});
assertSafeTree(backupOut, 'Apple backup extractZipBackup');

console.log('windows path checks passed');
