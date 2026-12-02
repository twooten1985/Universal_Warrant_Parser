/**
 * Google media sidecar JSON ("<media name>.json"): parsing both layouts, exact
 * pairing with an unpaired list, time and location fallback for the timeline,
 * map and reports, the server endpoint, and the plain-language inspector panel.
 * Synthetic data only.
 * Run: npx tsx scripts/verify-google-sidecar.ts
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { spawn, spawnSync } from 'child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import ffmpegPath from 'ffmpeg-static';
import {
  epochToIso,
  pairGoogleSidecars,
  parseGoogleSidecar,
  sidecarFileKey,
  sidecarTimeLines,
  unitForField,
} from '../src/lib/googleSidecar';
import { readMediaLocationWithSidecar } from '../src/lib/sidecarDisk';
import { migrate, loadCaseLocations, saveWorkspace } from '../src/lib/caseDatabase';
import { rescanCaseLocations } from '../src/lib/scanCaseLocations';
import { writeHtmlReportFolder } from '../src/lib/htmlReportDisk';
import { writePdfReport } from '../src/lib/pdfReport';
import { GoogleSidecarPanel } from '../src/components/GoogleSidecarPanel';
import type { AssembleReportArgs } from '../src/lib/caseReportHtml';
import type { UploadedFile } from '../src/types';
import { T, recordCameraPhoto, recordDeletedVideo, takeoutFavorite, takeoutTrashedNoGeo } from './googleSidecarFixtures';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

// 1. Units come from the field name.
assert(unitForField('a.clientCaptureTimeMs') === 'milliseconds', 'Ms is milliseconds');
assert(unitForField('a.modTimeUs') === 'microseconds', 'Us is microseconds');
assert(unitForField('a.timeStamp') === 'seconds', 'no suffix is seconds');
assert(epochToIso('1789398900000', 'milliseconds') === '2026-09-14T15:15:00.000Z', 'ms conversion');
assert(epochToIso('1789398900000000', 'microseconds') === '2026-09-14T15:15:00.000Z', 'us conversion');
assert(epochToIso('1789398900', 'seconds') === '2026-09-14T15:15:00.000Z', 's conversion');
assert(epochToIso('0', 'milliseconds') === null, 'zero is not a date');

// 2. Photos record, deleted screen recording, hasGeoData false.
const a = parseGoogleSidecar(JSON.stringify(recordDeletedVideo()))!;
assert(a.format === 'photos-record', 'record format detected');
const time = (label: string) => a.times.find(t => t.label === label);
assert(time('Captured')?.iso === T.capture && time('Captured')?.field.endsWith('clientCaptureTimeMs'), 'capture time from clientCaptureTimeMs');
assert(time('Uploaded to Google')?.iso === T.upload, 'upload time from originalUploadTimestampMs');
assert(time('Uploaded to Google (server record)')?.iso === T.upload, 'upload time from origin.uploadTime');
assert(time('Created at Google')?.iso === T.created, 'creationTimeMs');
assert(time('Last modified')?.iso === T.modified && time('Last modified')?.unit === 'microseconds', 'modTimeUs in microseconds');
assert(a.tzOffsetSec === -25200, 'timeZoneOffsetSec');
assert(a.timeStampInfo.length === 2 && a.timeStampInfo[0].source === 'EXIF' && a.timeStampInfo[1].source === 'FILE_MODIFIED', 'every timeStampInfoList entry with its source');
assert(a.capture?.iso === T.capture, 'best capture time');
const src = (label: string) => a.source.find(f => f.label === label)?.value;
assert(src('Device') === 'ExampleCo Model X1', 'device make and model');
assert(src('App') === 'com.example.recorder', 'app package');
assert(src('Backup method') === 'Synthetic backup', 'backup method in plain words');
assert(a.uploadIp === '203.0.113.44' && a.source.some(f => f.kind === 'ip'), 'upload IP');
assert(src('Made with') === 'Screen capture or screen recording', 'screen recording recognised');
assert(a.chips.includes('Deleted') && a.deleted?.deleteTimeIso === T.deleted && a.deleted.hardDeletionIso === T.hardDelete, 'deleted with times');
assert(a.deleted?.eligibleForUndelete === true && a.deleted.deleteSource === 'USER_ACTION', 'delete source and undelete flag');
assert(a.status.some(f => f.label === 'Upload status' && f.value === 'Upload complete'), 'upload status');
assert(a.status.some(f => f.label === 'Device folder' && f.value === 'Screen recordings'), 'local folder name');
assert(a.status.some(f => f.label === 'Main photo grid'), 'main grid visibility');
assert(!a.chips.includes('Hidden from grid'), 'VISIBLE is not hidden');
const det = (label: string) => a.details.find(f => f.label === label)?.value;
assert(det('Duration')?.startsWith('0:32') || det('Duration')?.startsWith('0:31'), `duration ${det('Duration')}`);
assert(det('Resolution') === '720 × 1280' && det('Original format') === 'MP4' && det('Video codec') === 'H264' && det('Audio codec') === 'AAC', 'video details');
assert(a.hasGeoData === false && !a.location && det('Location in metadata') === 'No location in metadata', 'hasGeoData false says no location');
const lines = sidecarTimeLines(T.capture, -25200, 'America/Chicago');
assert(lines[0] === '2026-09-14 15:15:00 UTC' && /08:15:00 \(device offset UTC-07:00\)/.test(lines[1]) && /10:15:00 CDT \(case zone America\/Chicago\)/.test(lines[2]), `time lines ${lines.join(' | ')}`);

// 3. Photos record with coordinates, not deleted.
const b = parseGoogleSidecar(recordCameraPhoto())!;
assert(!b.deleted && !b.chips.includes('Deleted'), 'not deleted');
assert(b.hasGeoData === true && b.location && Math.abs(b.location.lat - 39.0997) < 1e-6 && Math.abs(b.location.lng + 94.5786) < 1e-6 && b.location.alt === 270, 'E7 coordinates');
assert(b.source.find(f => f.label === 'Made with')?.value === 'Device camera', 'camera recognised');

// 4. Takeout layout: 0,0 ignored, EXIF copy used; status flags.
const c = parseGoogleSidecar(takeoutFavorite())!;
assert(c.format === 'takeout', 'takeout format');
assert(c.capture?.iso === T.takeoutTaken, 'photoTakenTime');
assert(c.zeroGeoFields.includes('geoData') && c.location?.field === 'geoDataExif' && Math.abs(c.location.lat - 39.0842) < 1e-6, 'geoData 0,0 ignored, geoDataExif used');
assert(c.chips.includes('Favorite') && !c.chips.includes('Archived'), 'favorite chip');
assert(c.people[0] === 'Example Person' && c.source.some(f => f.label === 'Link'), 'people and URL');
assert(c.source.some(f => f.label === 'Device type' && f.value === 'Android phone') && c.source.some(f => f.label === 'Device folder'), 'origin device');
const d = parseGoogleSidecar(takeoutTrashedNoGeo())!;
assert(!d.location && d.hasGeoData === false && d.chips.includes('Trashed'), 'trashed without location');
assert(d.source.some(f => f.label === 'Uploaded from' && f.value === 'Web upload'), 'web upload');
assert(parseGoogleSidecar('not json') === null, 'bad JSON is ignored');

// 5. Exact pairing only; everything else is listed.
const f = (rel: string, isMedia = false, provider = 'google') => ({ name: rel.split('/').pop()!, relativePath: rel, isMedia, provider });
const files = [
  f('Takeout/Google Photos/Trip/VID_A.mp4', true), f('Takeout/Google Photos/Trip/VID_A.mp4.json'),
  f('Takeout/Google Photos/Trip/IMG_B.JPG', true), f('Takeout/Google Photos/Trip/img_b.jpg.json'),
  f('Takeout/Google Photos/Trip/IMG_C.jpg', true), f('Takeout/Google Photos/Trip/IMG_C.jpg.supplemental-metadata.json'),
  f('Takeout/Google Photos/Trip/IMG_D(1).jpg', true), f('Takeout/Google Photos/Trip/IMG_D.jpg(1).json'),
  f('Takeout/Google Photos/Trip/A_VERY_LONG_SYNTHETIC_FILE_NAME_THAT_GOOGLE_CUTS_123.jpg', true), f('Takeout/Google Photos/Trip/A_VERY_LONG_SYNTHETIC_FILE_NAME_THAT_GOOGLE_CUT.json'),
  f('Takeout/Google Photos/Trip/IMG_E.jpg', true), f('Takeout/Google Photos/Other/IMG_E.jpg.json'),
  f('Takeout/Google Photos/Trip/metadata.json'),
  f('Takeout/Drive/clip.mp4', true),
];
const pairs = pairGoogleSidecars(files);
assert(pairs.byMedia.size === 2, `exact pairs ${pairs.byMedia.size}`);
assert(pairs.byMedia.get(sidecarFileKey(files[0]))?.name === 'VID_A.mp4.json', 'exact pair');
assert(pairs.byMedia.get(sidecarFileKey(files[2]))?.name === 'img_b.jpg.json', 'case-insensitive pair');
const unpairedNames = pairs.unpairedJson.map(x => x.name).sort();
assert(JSON.stringify(unpairedNames) === JSON.stringify(['A_VERY_LONG_SYNTHETIC_FILE_NAME_THAT_GOOGLE_CUT.json', 'IMG_C.jpg.supplemental-metadata.json', 'IMG_D.jpg(1).json', 'IMG_E.jpg.json']), `unpaired JSON ${unpairedNames}`);
const lonely = pairs.mediaWithoutJson.map(x => x.name).sort();
assert(lonely.length === 4 && lonely.some(n => n.startsWith('A_VERY_LONG')) && lonely.includes('IMG_C.jpg') && lonely.includes('IMG_D(1).jpg') && lonely.includes('IMG_E.jpg') && !lonely.includes('clip.mp4'), `media without JSON ${lonely}`);
assert(!unpairedNames.includes('metadata.json'), 'album metadata is not a sidecar');
// A shortened JSON name is listed, never matched to the long media name.
assert(![...pairs.byMedia.values()].some(x => x.name.includes('CUT.json')), 'truncated name is never matched');

// 6. Disk: a media file with no metadata takes time and place from its exact sidecar.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-sidecar-'));
const album = path.join(root, 'Takeout', 'Google Photos', 'Trip');
fs.mkdirSync(album, { recursive: true });
const jpg = path.join(album, 'IMG_0002.jpg');
const made = spawnSync(ffmpegPath || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=s=320x240', '-frames:v', '1', jpg], { stdio: 'ignore' });
assert(made.status === 0, 'synthetic JPEG');
fs.writeFileSync(path.join(album, 'IMG_0002.JPG.json'), JSON.stringify(takeoutFavorite()));
const vid = path.join(album, 'VID_A.mp4');
fs.writeFileSync(vid, Buffer.alloc(64));
fs.writeFileSync(`${vid}.json`, JSON.stringify(recordDeletedVideo()));
const lonelyJpg = path.join(album, 'IMG_C.jpg');
fs.copyFileSync(jpg, lonelyJpg);
fs.writeFileSync(path.join(album, 'IMG_C.jpg.supplemental-metadata.json'), JSON.stringify(recordCameraPhoto()));
const loc = readMediaLocationWithSidecar(jpg)!;
assert(loc.coordSource === 'google-sidecar' && Math.abs((loc.lat ?? 0) - 39.0842) < 1e-6, 'location from sidecar');
assert(loc.capturedAt === T.takeoutTaken && loc.capturedSource === 'google-sidecar', 'capture time from sidecar');
const vloc = readMediaLocationWithSidecar(vid)!;
assert(vloc.capturedAt === T.capture && vloc.lat == null, 'video: time from sidecar, no location');
const none = readMediaLocationWithSidecar(lonelyJpg);
assert(!none || (none.coordSource !== 'google-sidecar' && none.capturedSource !== 'google-sidecar'), 'a renamed sidecar is not used');

// 7. Rescan stores the sidecar point on the media file, without a duplicate sidecar record.
const db = new Database(path.join(root, 'case.sqlite'));
migrate(db);
const rel = (p: string) => path.relative(root, p).replace(/\\/g, '/');
saveWorkspace(db, {
  id: 'case-sidecar', active_provider: 'google', signature: 'sig', events: [],
  files: [
    { name: 'IMG_0002.jpg', relativePath: rel(jpg), size: fs.statSync(jpg).size, isMedia: true, mediaType: 'image', sourcePath: jpg, provider: 'google' },
    { name: 'IMG_0002.JPG.json', relativePath: rel(path.join(album, 'IMG_0002.JPG.json')), size: 100, isMedia: false, sourcePath: path.join(album, 'IMG_0002.JPG.json'), provider: 'google' },
  ],
} as any);
const scan = rescanCaseLocations(db, 'case-sidecar');
const patch = scan.media.find(m => m.name === 'IMG_0002.jpg');
assert(patch?.coordSource === 'google-sidecar' && patch.capturedSource === 'google-sidecar', 'rescan patch carries the sidecar source');
const stored = loadCaseLocations(db, 'case-sidecar', 0, 100);
assert(!stored.some(l => l.kind === 'sidecar' && /IMG_0002/i.test(l.fileName)), 'no duplicate sidecar point');
const reloaded = db.prepare(`SELECT captured_source, coord_source FROM case_files WHERE name = 'IMG_0002.jpg'`).get() as any;
assert(reloaded.captured_source === 'google-sidecar' && reloaded.coord_source === 'google-sidecar', 'sources saved');
db.close();

// 8. Reports label the source.
const report: AssembleReportArgs = {
  caseId: 'SYNTH-SIDECAR', agency: 'Example Agency', itemNumber: '1', examiner: 'Examiner', subject: 'Synthetic', providerName: 'Google',
  notes: '', logoDataUrl: '', generatedAtIso: '2026-12-02T20:00:00.000Z', appVersion: '5.3.0-beta.26', exhibitsOnly: false, blurImages: false,
  timeZone: 'UTC', redactIpAddresses: false, redactPii: false, includeAccount: false, includeMessages: false, includeTimeline: false,
  includeMedia: true, includeEntities: false, includeLocations: true, includeSources: false, embedMedia: false,
  events: [], tags: {}, accounts: [], entities: [],
  files: [{ name: 'IMG_0002.jpg', relativePath: rel(jpg), isMedia: true, mediaType: 'image', size: fs.statSync(jpg).size, content: '', sourcePath: jpg, provider: 'google',
    gps: { lat: 39.0842, lng: -94.5631 }, capturedAt: T.takeoutTaken, coordSource: 'google-sidecar', capturedSource: 'google-sidecar' } as any],
  locations: [{ lat: 39.0842, lng: -94.5631, label: 'IMG_0002.jpg (Google sidecar JSON)', cardId: '', capturedAt: T.takeoutTaken }],
};
const html = await writeHtmlReportFolder({ destDir: path.join(root, 'html'), report });
const htmlText = fs.readFileSync(html.htmlPath, 'utf8');
assert(/Time and place from[\s\S]{0,200}Google sidecar JSON \(capture time and location\)/.test(htmlText), 'HTML media card names the sidecar');
const pdf = await writePdfReport({ destPath: path.join(root, 'r.pdf'), report });
const pdfText = spawnSync('pdftotext', ['-layout', pdf.pdfPath, '-'], { encoding: 'utf8' });
if (pdfText.status === 0) assert(/Google sidecar JSON/.test(pdfText.stdout), 'PDF media card names the sidecar');

// 9. Inspector panel: plain summary first, raw JSON only inside the collapsed Source section.
const media: UploadedFile = { name: 'VID_A.mp4', relativePath: 'Trip/VID_A.mp4', content: '', size: 64, isMedia: true, mediaType: 'video', provider: 'google' };
const sidecarFile: UploadedFile = { name: 'VID_A.mp4.json', relativePath: 'Trip/VID_A.mp4.json', content: JSON.stringify(recordDeletedVideo()), size: 100, provider: 'google' };
const markup = renderToStaticMarkup(React.createElement(GoogleSidecarPanel, { file: media, sidecar: sidecarFile, timeZone: 'America/Chicago', onOpenIp: () => {} }));
const sourceAt = markup.indexOf('data-sidecar-section="source"');
assert(sourceAt > 0, 'Source section exists');
const summary = markup.slice(0, markup.indexOf('<details'));
for (const label of ['Captured', 'Uploaded to Google', 'Device', 'App', 'Made with', 'Upload IP', 'Location', 'Deleted', 'Duration', 'Resolution', 'Codecs']) {
  assert(summary.includes(`data-sidecar-row="${label}"`), `summary shows ${label}`);
}
assert(summary.includes('No location in metadata'), 'summary says no location');
assert(summary.includes('data-sidecar-chip="Deleted"'), 'Deleted chip');
assert(summary.includes('2026-09-14 10:15:00 CDT'), 'readable date in the case zone');
assert(summary.includes('data-sidecar-ip="203.0.113.44"'), 'IP opens the IP view');
for (const raw of ['clientCaptureTimeMs', 'photoTimestamps', 'uploadIpAddress', 'deleteTimeMs', '1789398900000', 'USER_ACTION', 'UPLOAD_COMPLETE']) {
  assert(!summary.includes(raw), `raw value ${raw} leaked into the summary`);
}
assert(!/<details[^>]*\bopen\b/.test(markup), 'sections start collapsed');
assert(markup.slice(sourceAt).includes('clientCaptureTimeMs') && markup.slice(sourceAt).includes('data-sidecar-raw') && markup.slice(sourceAt).includes('USER_ACTION'), 'Source holds field names and raw values');
assert(!summary.includes('data-sidecar-row="People"') && !summary.includes('data-sidecar-row="Link"'), 'empty fields are hidden');

// 10. Server: /api/media/sidecar and /api/media/exif.
const port: number = await new Promise(resolve => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)); });
});
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const server = spawn(process.execPath, [path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'server.ts'], {
  cwd: process.cwd(), env: { ...process.env, PORT: String(port), DATABASE_PATH: path.join(dataDir, 'db.sqlite'), NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
server.stdout.on('data', x => { out += x; });
server.stderr.on('data', x => { out += x; });
const base = `http://127.0.0.1:${port}`;
try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/api/diagnostics`)).ok) break; } catch { /* starting */ }
    if (i > 150) throw new Error(`server did not start\n${out}`);
    await new Promise(r => setTimeout(r, 200));
  }
  const reg = await fetch(`${base}/api/media/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [jpg, vid, lonelyJpg, path.join(album, 'IMG_C.jpg.supplemental-metadata.json')] }) });
  assert(reg.ok, 'register');
  const side = await (await fetch(`${base}/api/media/sidecar?path=${encodeURIComponent(vid)}`)).json();
  assert(side.found && side.name === 'VID_A.mp4.json' && side.info?.chips.includes('Deleted') && typeof side.raw === 'string', 'sidecar endpoint');
  const wrong = await (await fetch(`${base}/api/media/sidecar?path=${encodeURIComponent(lonelyJpg)}&json=${encodeURIComponent(path.join(album, 'IMG_C.jpg.supplemental-metadata.json'))}`)).json();
  assert(wrong.found === false, 'a JSON with a different name is refused');
  const exif = await (await fetch(`${base}/api/media/exif?path=${encodeURIComponent(jpg)}`)).json();
  assert(exif.coordSource === 'google-sidecar' && exif.capturedSource === 'google-sidecar' && exif.gps, 'exif endpoint falls back to the sidecar');
} finally {
  server.kill('SIGTERM');
}
fs.rmSync(root, { recursive: true, force: true });
console.log('google sidecar checks passed');
