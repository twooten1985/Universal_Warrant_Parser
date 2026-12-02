/**
 * The PDF report is the styled report, not plain text: colored section headers,
 * category bars, summary table and donut, tables, JPEG thumbnails, clickable links,
 * and the location map drawn offline with numbered markers that jump to records.
 * Also checks the HTML report carries the same offline map.
 * Synthetic data only.
 * Run: npx tsx scripts/verify-pdf-map.ts
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { spawnSync } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { writePdfReport } from '../src/lib/pdfReport';
import { writeHtmlReportFolder } from '../src/lib/htmlReportDisk';
import { planStaticMap } from '../src/lib/staticMap';
import { basemapFor } from '../src/lib/staticMapBasemap';
import type { AssembleReportArgs } from '../src/lib/caseReportHtml';

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-pdf-map-'));
const files: AssembleReportArgs['files'] = [];
for (let i = 0; i < 3; i++) {
  const photo = path.join(root, `IMG_${i}.jpg`);
  const made = spawnSync(ffmpegPath || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=s=160x120', '-frames:v', '1', photo], { stdio: 'ignore' });
  assert(made.status === 0, 'synthetic JPEG could not be created');
  files.push({ name: `IMG_${i}.jpg`, relativePath: `google/Photos/IMG_${i}.jpg`, isMedia: true, mediaType: 'image', size: fs.statSync(photo).size, content: '', sourcePath: photo, sha256: 'c'.repeat(64), md5: 'd'.repeat(32), provider: 'google', gps: { lat: 39.09 + i * 0.01, lng: -94.58 + i * 0.01 } });
}
const locations = [
  { lat: 39.1, lng: -94.6, label: 'Records.json', cardId: '', capturedAt: '2026-09-03 12:00:00 UTC', eventId: 'loc-1', tagged: true },
  { lat: 39.12, lng: -94.55, label: 'IMG_1.jpg', cardId: '', capturedAt: '2026-09-02', tagged: false },
  { lat: 38.97, lng: -94.69, label: 'Synthetic cell site', cardId: '', capturedAt: '2026-09-01', tagged: false },
];
const report: AssembleReportArgs = {
  caseId: 'SYNTH-MAP', agency: 'Example Agency', itemNumber: '3', examiner: 'Examiner', subject: 'Synthetic Subject', providerName: 'Google',
  notes: 'Synthetic.', logoDataUrl: '', generatedAtIso: '2026-12-02T20:00:00.000Z', appVersion: '5.3.0-beta.26',
  exhibitsOnly: false, blurImages: false, timeZone: 'UTC', redactIpAddresses: false, redactPii: false,
  includeAccount: true, includeMessages: true, includeTimeline: true, includeMedia: true, includeEntities: true, includeLocations: true, includeSources: true,
  embedMedia: false,
  events: [
    { id: 'msg-1', timestamp: '2026-09-05 17:32:02 UTC', category: 'message', sender: 'synthetic.user@example.test', recipient: 'friend@example.test', content: 'See https://example.test/meet', sourceFile: 'Chat.json', conversation: 'Synthetic chat' },
    { id: 'con-1', timestamp: '2026-09-04 08:00:00 UTC', category: 'connection', sender: 'synthetic.user@example.test', content: 'Login', ipAddress: '203.0.113.10', sourceFile: 'AccessLog.csv' },
    { id: 'loc-1', timestamp: '2026-09-03 12:00:00 UTC', category: 'other', sender: 'Location History', content: 'Visited place', sourceFile: 'Records.json', details: { latitude: 39.1, longitude: -94.6 } },
  ] as AssembleReportArgs['events'],
  files,
  tags: { 'msg-1': { tagged: true, notes: 'Synthetic note', labels: ['t1'] }, 'loc-1': { tagged: true } },
  tagDefinitions: [{ id: 't1', name: 'Key', color: '#b45309' }],
  accounts: [{ provider: 'google', userId: '100000001001', displayName: 'Synthetic User', email: 'synthetic.user@example.test' }],
  locations,
  entities: [{ value: '203.0.113.10', type: 'ip', providers: ['google'], detail: 'AccessLog.csv' }],
};

const dest = path.join(root, 'report.pdf');
const written = await writePdfReport({ destPath: dest, report });
const pdf = fs.readFileSync(dest);
const latin = pdf.toString('latin1');
assert(latin.startsWith('%PDF-'), 'output is a PDF');

// Inflate every content stream so drawing operators can be checked.
let ops = '';
const re = /stream\r?\n/g;
let m: RegExpExecArray | null;
while ((m = re.exec(latin))) {
  const start = m.index + m[0].length;
  const end = latin.indexOf('endstream', start);
  if (end < 0) break;
  const raw = pdf.subarray(start, end);
  try { ops += zlib.inflateSync(raw).toString('latin1') + '\n'; } catch { /* images and fonts */ }
  re.lastIndex = end + "endstream".length;
}
const fills: number[][] = [];
for (const hit of ops.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(?:rg|RG|scn|SCN)\b/g)) fills.push([Number(hit[1]), Number(hit[2]), Number(hit[3])]);
const hasFill = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const want = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => v / 255);
  return fills.some(f => f.every((v, i) => Math.abs(v - want[i]) < 0.004));
};

// Styled sections, the same colors as the HTML report.
for (const [label, hex] of [['message bar', '#1f8a4c'], ['logins bar', '#c0392b'], ['media bar', '#8e44ad'], ['locations heading', '#d68910'], ['summary accent', '#2f6fd8']]) {
  assert(hasFill(hex), `PDF is missing the ${label} color ${hex}: it looks like plain text`);
}
const painted = (ops.match(/\n(?:f|f\*|S|B|b|B\*)\n/g) || []).length;
assert(painted > 40, `PDF draws boxes, bars and table rules, not only text (painted paths: ${painted})`);
for (const dest of ['sec-account', 'sec-messages', 'sec-timeline', 'sec-media', 'sec-locations', 'sec-entities', 'sec-sources', 'type-connection']) {
  assert(latin.includes(`(${dest})`), `named destination ${dest} is missing`);
}
// Links
assert((latin.match(/\/Subtype\s*\/Link/g) || []).length >= 15, 'PDF has link annotations for sections, records, markers and coordinates');
assert(/\/URI\s*\(https:\/\/example\.test\/meet\)/.test(latin), 'a web address in a record opens');
assert(/openstreetmap\.org/.test(latin), 'coordinates link to the map site');
// Thumbnails
assert((latin.match(/\/DCTDecode/g) || []).length >= 3, 'JPEG thumbnails are embedded');
assert(written.images >= 3 && written.placeholders === 0, `images=${written.images} placeholders=${written.placeholders}`);
// Map
assert(written.mapMarkers >= 3, `map markers drawn: ${written.mapMarkers}`);
assert(hasFill("#dce8f2") || hasFill('#f3f1ea'), 'map background is drawn');
assert(latin.includes('(loc-1)') || /\(loc-\d+\)/.test(latin), 'map markers have jump targets in the list');
const plan = planStaticMap(locations, { basemap: basemapFor(locations) });
assert(plan.paths.some(p => p.fill !== 'none'), 'bundled land outline is available offline');
assert(plan.paths.some(p => p.dash), 'graticule is drawn');
assert(plan.markers.length === 3 && plan.markers[0].n === 1, 'markers are numbered');

// Optional: rasterize the map page and look for marker red, when poppler is installed.
const probe = spawnSync('pdftoppm', ['-v'], { encoding: 'utf8' });
if (probe.status === 0 || /pdftoppm/.test(String(probe.stderr))) {
  const prefix = path.join(root, 'page');
  const pdfinfo = spawnSync('pdftotext', ['-layout', dest, '-'], { encoding: 'utf8' });
  const pages = String(pdfinfo.stdout).split('\f');
  const mapPage = pages.findIndex(text => /Locations/.test(text) && /Map #/.test(text)) + 1;
  assert(mapPage > 0, 'the Locations page with the map table was found');
  spawnSync('pdftoppm', ['-r', '40', '-f', String(mapPage), '-l', String(mapPage), dest, prefix]);
  const ppm = fs.readdirSync(root).find(name => name.startsWith('page') && name.endsWith('.ppm'));
  assert(ppm, 'map page rendered');
  const img = fs.readFileSync(path.join(root, ppm!));
  const header = img.toString('latin1', 0, 30).split(/\s+/);
  const dataStart = img.length - Number(header[1]) * Number(header[2]) * 3;
  let red = 0;
  for (let i = dataStart; i < img.length; i += 3) if (img[i] > 170 && img[i + 1] < 90 && img[i + 2] < 80) red += 1;
  assert(red > 20, `marker red pixels on the map page: ${red}`);
}

// HTML report: same offline map, no tile requests.
const html = await writeHtmlReportFolder({ destDir: path.join(root, 'html'), report });
const text = fs.readFileSync(html.htmlPath, 'utf8');
assert(text.includes('data-map="static"') && text.includes('class="plotmap"'), 'HTML report has the offline map');
assert(!/tile\.openstreetmap|\{z\}\/\{x\}\/\{y\}|leaflet/i.test(text), 'HTML report does not load map tiles');
assert(/Natural Earth/.test(text), 'HTML map credits the bundled boundaries');

console.log(`pdf map checks passed (${written.pages} pages, ${written.images} thumbnails, ${written.mapMarkers} map markers)`);
