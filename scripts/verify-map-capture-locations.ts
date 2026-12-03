/**
 * beta.27 regressions. Synthetic data only.
 *  1. Map capture no longer uses html2canvas (which throws on Tailwind v4 oklch colors); the
 *     desktop capture IPC exists and the capture reaches the HTML and PDF reports.
 *  2. Tagged map points become exhibits (Exhibits page, HTML and PDF) and their meta survives a save.
 *  3. A large case previews the first records instead of "too large to preview"; exports stay complete.
 *  4. Dotted dates such as 07.01.06.41 are never treated as IP addresses or looked up online.
 * Run: npx tsx scripts/verify-map-capture-locations.ts
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'node:url';
import ffmpegPath from 'ffmpeg-static';
import { isIpv6, isValidIpAddress, isValidIpv4 } from '../src/lib/ipAddress';
import { extractIps, isNonPublicIp } from '../src/lib/googleFolders';
import { ipMapRecords } from '../src/lib/googleView';
import { isMappableIpAddress } from '../src/lib/discordSession';
import { exhibitEventsFromTags, type TagEntry } from '../src/lib/exhibits';
import { locationExhibitMeta, taggedLocationsFromTags, withLocationTagMeta } from '../src/lib/locationExhibit';
import { locationTagKey } from '../src/lib/locationTag';
import { readEvidenceTagExport, readTagMeta } from '../src/lib/evidenceTags';
import { assembleCaseReport, cleanMapCapture, prepareCaseReport, type AssembleReportArgs } from '../src/lib/caseReportHtml';
import { writePdfReport } from '../src/lib/pdfReport';
import { clampCaptureRect, isPngDataUrl } from '../src/lib/mapCapture';
import { REPORT_PREVIEW_LIMIT } from '../src/lib/reportPreview';
import type { ForensicEvent } from '../src/types';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
function assert(condition: unknown, message: string): void {
  checks += 1;
  if (!condition) throw new Error(message);
}
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

// ---------- 4. IP validation ----------
const stamps = ['07.01.06.41', '08.27.14.15', '11.04.08.37', '09.09.00.07', '01.02.03.04'];
for (const s of stamps) {
  assert(!isValidIpv4(s), `${s} is a dotted date, not IPv4`);
  assert(!isValidIpAddress(s), `${s} is not an IP address`);
  assert(isNonPublicIp(s), `${s} is never treated as a public IP`);
  assert(!isMappableIpAddress(s), `${s} is not mappable`);
}
for (const ip of ['203.0.113.10', '198.51.100.7', '8.8.8.8', '1.0.0.1', '255.255.255.255', '0.0.0.0']) assert(isValidIpv4(ip), `${ip} is valid IPv4`);
for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '1.2.3.4:80', 'a.b.c.d', ' ', '']) assert(!isValidIpv4(bad), `${JSON.stringify(bad)} is not IPv4`);
for (const v6 of ['2001:db8::1', '2001:0db8:0000:0000:0000:ff00:0042:8329', '::ffff:203.0.113.10', 'fe80::1%eth0']) assert(isIpv6(v6) && isValidIpAddress(v6), `${v6} is valid IPv6`);
for (const bad of ['2001:db8:::1', '12:34:56', 'gggg::1']) assert(!isIpv6(bad), `${bad} is not IPv6`);
const text = 'Photo taken 2026-07.01.06.41 and synced at 08.27.14.15; login from 203.0.113.10 and 2001:db8::5';
const found = extractIps(text);
assert(found.includes('203.0.113.10') && found.includes('2001:db8::5'), `real IPs are still extracted: ${found.join(',')}`);
assert(!found.some(ip => stamps.includes(ip) || /^0\d/.test(ip)), `dotted dates are not extracted: ${found.join(',')}`);
const ipEvents: ForensicEvent[] = [
  { id: 'e1', timestamp: '2026-07-01T06:41:00Z', category: 'connection', sender: 'x', content: '', sourceFile: 'a.csv', ipAddress: '07.01.06.41' },
  { id: 'e2', timestamp: '2026-07-01T06:41:00Z', category: 'connection', sender: 'x', content: '', sourceFile: 'a.csv', details: { extractedIP: '11.04.08.37' } },
  { id: 'e3', timestamp: '2026-07-01T06:41:00Z', category: 'connection', sender: 'x', content: '', sourceFile: 'a.csv', ipAddress: '203.0.113.10' },
];
const mapped = ipMapRecords(ipEvents).map(row => row.ip);
assert(mapped.length === 1 && mapped[0] === '203.0.113.10', `only the real IP reaches the map/IP lookup: ${mapped.join(',')}`);
const mapSrc = read('src/components/LocationsMap.tsx');
const fetchAt = mapSrc.indexOf('https://ipinfo.io/');
const guardAt = mapSrc.indexOf('isValidIpAddress(ip)');
assert(guardAt > 0 && guardAt < fetchAt, 'LocationsMap validates the address before any ipinfo.io request');
assert(/encodeURIComponent\(ip\)/.test(mapSrc), 'the lookup URL encodes the address');

// ---------- 1. capture path ----------
const pkg = JSON.parse(read('package.json'));
assert(!pkg.dependencies?.html2canvas && !pkg.devDependencies?.html2canvas, 'html2canvas is no longer a dependency');
assert(!!pkg.dependencies?.['html-to-image'], 'html-to-image is the DOM fallback');
const srcFiles: string[] = [];
const walk = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(tsx?|cjs|mjs)$/.test(entry.name)) srcFiles.push(full);
  }
};
walk(path.join(root, 'src'));
for (const file of srcFiles) assert(!/from ['"]html2canvas['"]|require\(['"]html2canvas['"]\)/.test(fs.readFileSync(file, 'utf8')), `${path.relative(root, file)} does not import html2canvas`);
assert(/captureMapElement/.test(mapSrc) && !/html2canvas/.test(mapSrc), 'LocationsMap uses the oklch-safe capture');
assert(/onCaptureRef\.current\?\.\(/.test(mapSrc), 'LocationsMap hands the capture to the app for the report');
assert(/captureRect\(rect\)\s*{\s*return ipcRenderer\.invoke\('uwrp-capture-rect'/.test(read('electron-preload.cjs')), 'preload exposes captureRect');
assert(/ipcMain\.handle\('uwrp-capture-rect'[\s\S]{0,900}capturePage\(/.test(read('electron-main.cjs')), 'main process captures with capturePage');
const appSrc = read('src/App.tsx');
assert(/onCapture=\{setMapCapture\}/.test(appSrc), 'the app keeps the capture');
assert(/tags: exhibitTags,\s*mapCapture,/.test(appSrc), 'the in-window report gets the capture');
assert(/evidenceTags: exhibitTags,\s*tagDefinitions,\s*mapCapture,/.test(appSrc), 'server report requests carry the capture');
assert(/mapCapture: cleanMapCapture\(body\.mapCapture\)/.test(read('server.ts')), 'the server passes the capture to HTML/PDF');
assert(clampCaptureRect({ x: -10, y: 20.4, width: 500, height: 4000 }, { width: 1280, height: 800 })?.height === 780, 'capture rect is clamped to the viewport');
assert(clampCaptureRect({ x: 2000, y: 0, width: 100, height: 100 }, { width: 1280, height: 800 }) === null, 'off-screen rect is rejected');
assert(!isPngDataUrl('data:image/png;base64,') && !isPngDataUrl('data:text/html;base64,PGh0bWw+'), 'empty/non-PNG captures are rejected');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-b27-'));
const pngPath = path.join(tmp, 'map.png');
const made = spawnSync(ffmpegPath || 'ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=s=320x200', '-frames:v', '1', pngPath], { stdio: 'ignore' });
assert(made.status === 0, 'synthetic PNG could not be created');
const pngUrl = `data:image/png;base64,${fs.readFileSync(pngPath).toString('base64')}`;
assert(isPngDataUrl(pngUrl), 'synthetic capture is a PNG data URL');
const capture = { dataUrl: pngUrl, capturedAt: '2026-12-03T13:00:00.000Z', caption: '3 points shown, 2 tagged.' };
assert(cleanMapCapture(capture)?.dataUrl === pngUrl, 'a PNG capture is accepted');
assert(cleanMapCapture({ dataUrl: 'javascript:alert(1)' }) === null, 'a non-image capture is dropped');
assert(cleanMapCapture({ dataUrl: '"><script>' }) === null, 'markup is never accepted as a capture');

// ---------- 2. tagged locations become exhibits ----------
const photoPoint = { id: 'google/Photos/IMG_0001.jpg-IMG_0001.jpg', kind: 'photo-exif' as const, lat: 39.0997, lng: -94.5786, title: 'IMG_0001.jpg', fileName: 'IMG_0001.jpg', filePath: 'google/Photos/IMG_0001.jpg', capturedAt: '2026-07-01T06:41:00Z', coordSource: 'exif' };
const ipPoint = { id: 'ip-203.0.113.10', kind: 'ip' as const, lat: 37.751, lng: -97.822, title: '203.0.113.10', fileName: 'AccessLog.csv', coordSource: 'ipinfo' };
const eventPoint = { id: 'loc-1', eventId: 'loc-1', kind: 'location-record' as const, lat: 39.2, lng: -94.4, title: 'Records.json', fileName: 'Records.json', coordSource: 'event' };
const photoKey = locationTagKey(photoPoint);
const ipKey = locationTagKey(ipPoint);
assert(photoKey.startsWith('location-') && ipKey.startsWith('location-'), 'non-record points use location- keys');
assert(locationTagKey(eventPoint) === 'loc-1', 'record points use the record id');

// A tag saved by beta.26 (no meta) is filled in from the point.
const legacy: Record<string, TagEntry> = { [photoKey]: { tagged: true, notes: 'Synthetic note' }, 'loc-1': { tagged: true } };
const filled = withLocationTagMeta(legacy, [photoPoint, eventPoint], new Set(['loc-1']));
assert(filled !== legacy && filled[photoKey].meta?.kind === 'location' && filled[photoKey].meta?.lat === photoPoint.lat, 'legacy location tag gets exhibit meta');
assert(!('meta' in filled['loc-1']), 'a record tag is left alone');
assert(withLocationTagMeta(filled, [photoPoint], new Set()) === filled, 'already-filled tags are returned unchanged');
const beforeFix = exhibitEventsFromTags(legacy, new Set(['loc-1']));
assert(beforeFix.length === 0, 'reproduces the bug: a tag without meta was not an exhibit');
// A tag made now (the map passes meta) and an IP point.
const tags: AssembleReportArgs['tags'] = {
  ...filled,
  [ipKey]: { tagged: true, notes: '', meta: locationExhibitMeta(ipPoint) },
};
const exhibitEvents = exhibitEventsFromTags(tags, new Set(['loc-1']));
const photoExhibit = exhibitEvents.find(e => e.id === photoKey);
assert(photoExhibit && /Location 39\.09970, -94\.57860/.test(photoExhibit.content) && photoExhibit.location === '39.09970, -94.57860', 'tagged photo location is an exhibit with coordinates');
assert(photoExhibit!.timestamp === '2026-07-01T06:41:00Z', 'exhibit keeps the capture time');
assert(exhibitEvents.some(e => e.id === ipKey && /IP geolocation \(approximate\)/.test(e.content)), 'tagged IP point is an exhibit marked approximate');
// Meta survives a save/load round trip (lat/lng are numbers).
const roundTrip = readEvidenceTagExport(JSON.parse(JSON.stringify({ kind: 'uwrp-evidence-tags', version: 1, caseId: 'SYNTH', exportedAt: '2026-12-03T00:00:00Z', evidence_tags: tags })));
const rt = roundTrip?.evidenceTags?.[ipKey];
assert(rt?.meta?.lat === ipPoint.lat && rt?.meta?.lng === ipPoint.lng && rt?.meta?.locationKind === 'ip' && rt?.meta?.kind === 'location', 'location meta survives the tag export/import');
const dbMeta = readTagMeta(JSON.parse(JSON.stringify(locationExhibitMeta(photoPoint))));
assert(dbMeta?.lat === photoPoint.lat && dbMeta?.lng === photoPoint.lng && dbMeta?.kind === 'location', 'location meta survives the case database save');
assert(taggedLocationsFromTags(tags, []).some(row => row.tagKey === ipKey && row.label === 'IP geolocation (approximate)'), 'tagged IP point becomes a report location row');

const events: ForensicEvent[] = [
  { id: 'loc-1', timestamp: '2026-09-03T12:00:00Z', category: 'other', sender: 'Location History', content: 'Synthetic place', sourceFile: 'Records.json', details: { latitude: 39.2, longitude: -94.4 } },
  { id: 'msg-1', timestamp: '2026-09-05T17:32:02Z', category: 'message', sender: 'synthetic.user@example.test', recipient: 'friend@example.test', content: 'Synthetic message', sourceFile: 'Chat.json' },
];
const baseReport: AssembleReportArgs = {
  caseId: 'SYNTH-B27', agency: 'Example Agency', itemNumber: '1', examiner: 'Examiner', subject: 'Synthetic Subject', providerName: 'Google',
  notes: 'Synthetic.', logoDataUrl: '', generatedAtIso: '2026-12-03T13:00:00.000Z', appVersion: pkg.version,
  exhibitsOnly: false, blurImages: false, timeZone: 'UTC', redactIpAddresses: false, redactPii: false,
  includeAccount: true, includeMessages: true, includeTimeline: true, includeMedia: true, includeEntities: true, includeLocations: true, includeSources: true,
  embedMedia: false,
  // Server exports pass only saved records; the tag-only exhibits must be added by the report itself.
  events,
  files: [],
  tags,
  accounts: [],
  locations: [
    { lat: photoPoint.lat, lng: photoPoint.lng, label: 'IMG_0001.jpg', cardId: '', capturedAt: photoPoint.capturedAt, tagKey: photoKey, tagged: true },
    { lat: 39.2, lng: -94.4, label: 'Records.json', cardId: '', capturedAt: '', eventId: 'loc-1', tagKey: 'loc-1', tagged: true },
  ],
  entities: [],
  mapCapture: capture,
};
for (const exhibitsOnly of [false, true]) {
  const prepared = prepareCaseReport({ ...baseReport, exhibitsOnly });
  const card = prepared.input.cards.find(c => c.content.includes('Location 39.09970, -94.57860'));
  assert(card && card.tagged, `tagged photo location is a tagged report card (exhibitsOnly=${exhibitsOnly})`);
  assert(prepared.input.cards.some(c => c.tagged && /IP geolocation/.test(c.content)), `tagged IP point is a report card (exhibitsOnly=${exhibitsOnly})`);
  const row = prepared.input.locations.find(l => l.tagKey === photoKey);
  assert(row && row.cardId === card!.id, 'the location row links to its exhibit card');
  assert(prepared.input.locations.some(l => l.tagKey === ipKey), 'the tagged IP point is in the locations list');
  assert(prepared.input.totals.tagged === 3, `tagged total counts location exhibits: ${prepared.input.totals.tagged}`);
}
const html = assembleCaseReport(baseReport).html;
const exhibitNumbers = [...html.matchAll(/EXHIBIT-(\d+)/g)].map(m => Number(m[1]));
assert(new Set(exhibitNumbers).size >= 3, `HTML numbers the location exhibits: ${exhibitNumbers.length}`);
assert(html.includes('id="map-capture"') && html.includes(pngUrl.slice(0, 120)), 'HTML report shows the map capture');
assert(/Map capture from the Locations tab\. Captured [^<]*2026[^<]*\. 3 points shown, 2 tagged\./.test(html), 'capture caption is in the HTML');
const noCapture = assembleCaseReport({ ...baseReport, mapCapture: null }).html;
assert(!noCapture.includes('id="map-capture"'), 'no capture, no capture figure');

const pdfPath = path.join(tmp, 'report.pdf');
const pdf = await writePdfReport({ destPath: pdfPath, report: baseReport });
assert(pdf.mapCaptured, 'PDF draws the map capture');
const pdfText = spawnSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8' });
if (pdfText.status === 0) {
  const t = String(pdfText.stdout);
  assert(/Map capture from the Locations tab/.test(t), 'PDF has the capture caption');
  assert(/EXHIBIT-\d+[\s\S]*Location 39\.09970, -94\.57860/.test(t), 'PDF has the location exhibit');
}

// ---------- 3. preview of a large case ----------
const big: ForensicEvent[] = [];
for (let i = 0; i < 6000; i++) big.push({ id: `evt-${i}`, timestamp: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString(), category: i % 2 ? 'message' : 'connection', sender: `synthetic${i % 7}@example.test`, content: `Synthetic record ${i}`, sourceFile: 'Synthetic.csv' });
const bigFiles: AssembleReportArgs['files'] = [];
for (let i = 0; i < 900; i++) bigFiles.push({ name: `IMG_${i}.jpg`, relativePath: `Photos/IMG_${i}.jpg`, isMedia: true, mediaType: 'image', size: 10, content: '', sourcePath: '' });
const bigTags: AssembleReportArgs['tags'] = { 'evt-5999': { tagged: true }, 'media-file-IMG_899.jpg': { tagged: true } };
const bigArgs: AssembleReportArgs = { ...baseReport, events: big, files: bigFiles, tags: bigTags, locations: [], mapCapture: null };
const t0 = Date.now();
const preview = prepareCaseReport({ ...bigArgs, previewLimit: REPORT_PREVIEW_LIMIT });
const ms = Date.now() - t0;
const recordCards = preview.input.cards.filter(c => c.category !== 'media');
const mediaCards = preview.input.cards.filter(c => c.category === 'media');
assert(recordCards.length === REPORT_PREVIEW_LIMIT.maxCards, `preview builds ${REPORT_PREVIEW_LIMIT.maxCards} record cards, got ${recordCards.length}`);
assert(mediaCards.length === REPORT_PREVIEW_LIMIT.maxMedia, `preview builds ${REPORT_PREVIEW_LIMIT.maxMedia} media cards, got ${mediaCards.length}`);
assert(recordCards.some(c => c.tagged && c.content === 'Synthetic record 5999'), 'a tagged record past the limit is still in the preview');
assert(mediaCards.some(c => c.tagged && c.content === 'IMG_899.jpg'), 'tagged media past the limit is still in the preview');
assert(/Preview only: .*1,500 of 6,000 records and 300 of 900 media items/.test(preview.input.previewNote || ''), `preview says it is cut down: ${preview.input.previewNote}`);
assert(preview.input.totals.events === 6000 && preview.input.totals.media === 900, 'preview counts cover the whole case');
const previewHtml = assembleCaseReport({ ...bigArgs, previewLimit: REPORT_PREVIEW_LIMIT }).html;
assert(previewHtml.includes('id="preview-note"'), 'preview HTML shows the note');
assert(ms < 5000, `preview prepares quickly (${ms} ms)`);
const full = prepareCaseReport(bigArgs);
assert(full.input.cards.filter(c => c.category !== 'media').length === 6000 && !full.input.previewNote, 'exports are not cut down');
assert(!/too large to preview/.test(appSrc), 'the "too large to preview" refusal is gone');
assert(/srcDoc=\{reportPreviewHtml\}/.test(appSrc) && /REPORT_PREVIEW_LIMIT/.test(appSrc), 'the preview uses the limited build');

console.log(`map capture / tagged locations / preview / IP checks passed (${checks} checks)`);
