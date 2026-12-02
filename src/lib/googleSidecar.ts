/**
 * Google media sidecar JSON ("<media file name>.json").
 *
 * Two layouts are read:
 *  - Takeout: title, photoTakenTime, creationTime, geoData, geoDataExif, people,
 *    url, googlePhotosOrigin, appSource, favorited, trashed, archived ...
 *  - Photos record (legal process returns): photoTimestamps, photoMetadata,
 *    photosIdentifiers, deletedPhotos, photoTextFields, photoFilterConfigurations.
 *
 * Pairing is exact only: "<media name>.json" in the same folder, case-insensitive.
 * Truncated or renamed JSON files are listed as unpaired, never guessed.
 *
 * Pure module: runs in the window and in the server.
 */

export type SidecarFormat = 'takeout' | 'photos-record' | 'unknown';

export interface SidecarTime {
  label: string;
  /** JSON path of the value, so every line can be traced to the source. */
  field: string;
  raw: string;
  unit: 'seconds' | 'milliseconds' | 'microseconds' | 'iso';
  iso: string | null;
}

export interface SidecarStampInfo {
  field: string;
  source: string;
  raw: string;
  iso: string | null;
}

export interface SidecarGeo {
  label: string;
  field: string;
  lat: number;
  lng: number;
  alt: number | null;
}

export interface SidecarFact {
  label: string;
  field: string;
  value: string;
  kind?: 'ip' | 'url' | 'time' | 'text';
  iso?: string | null;
  /** The value exactly as stored in the JSON, when it differs from what is shown. */
  raw?: string;
}

export interface SidecarDeleted {
  deleteSource: string | null;
  deleteTimeIso: string | null;
  hardDeletionIso: string | null;
  eligibleForUndelete: boolean | null;
}

export interface GoogleSidecarInfo {
  format: SidecarFormat;
  title: string | null;
  description: string | null;
  times: SidecarTime[];
  timeStampInfo: SidecarStampInfo[];
  /** Offset the device reported, in seconds east of UTC. */
  tzOffsetSec: number | null;
  geo: SidecarGeo[];
  /** Coordinates that were exactly 0,0 (Google's "no location"). */
  zeroGeoFields: string[];
  /** Explicit flag from the record, when present. */
  hasGeoData: boolean | null;
  source: SidecarFact[];
  status: SidecarFact[];
  details: SidecarFact[];
  deleted: SidecarDeleted | null;
  /** Short status chips, e.g. Deleted, Trashed, Archived, Favorite. */
  chips: string[];
  people: string[];
  uploadIp: string | null;
  /** Best capture time for the timeline when the media file has none. */
  capture: SidecarTime | null;
  /** Best coordinates for the map when the media file has none. */
  location: SidecarGeo | null;
}

export const SIDECAR_SOURCE = 'google-sidecar';
export const SIDECAR_SOURCE_LABEL = 'Google sidecar JSON';

const MEDIA_EXT = /\.(jpe?g|png|gif|heic|heif|webp|tiff?|dng|bmp|avif|raw|cr2|nef|arw|mp4|mov|m4v|3gp|3gpp|avi|mkv|webm|mts|m2ts|wmv|mpg|mpeg)$/i;
const MIN_EPOCH_MS = Date.UTC(1990, 0, 1);
const MAX_EPOCH_MS = Date.UTC(2100, 0, 1);

type Json = any;

function get(obj: Json, path: string): Json {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function text(value: Json): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function bool(value: Json): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** Unit from the field name: ...Ms milliseconds, ...Us microseconds, otherwise seconds. */
export function unitForField(field: string): SidecarTime['unit'] {
  const key = field.split('.').pop() || field;
  if (/Ms$/.test(key) || /_ms$/i.test(key)) return 'milliseconds';
  if (/Us$/.test(key) || /_us(ec)?$/i.test(key)) return 'microseconds';
  return 'seconds';
}

/** Convert an epoch value (string or number) in the given unit to ISO UTC. Invalid or zero gives null. */
export function epochToIso(raw: Json, unit: SidecarTime['unit']): string | null {
  if (raw == null || raw === '') return null;
  if (unit === 'iso') {
    const ms = Date.parse(String(raw));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const s = String(raw).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  let ms: number;
  if (unit === 'microseconds') {
    // Microsecond values pass 2^53; drop the last three digits before converting.
    const whole = s.split('.')[0];
    ms = whole.length > 3 ? Number(whole.slice(0, -3)) : 0;
  } else if (unit === 'milliseconds') {
    ms = Number(s);
  } else {
    ms = Number(s) * 1000;
  }
  if (!Number.isFinite(ms) || ms < MIN_EPOCH_MS || ms > MAX_EPOCH_MS) return null;
  return new Date(ms).toISOString();
}

function e7(value: Json, isE7: boolean): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return isE7 ? n / 1e7 : n;
}

function geoFrom(obj: Json): { lat: number; lng: number; alt: number | null } | null {
  if (!obj || typeof obj !== 'object') return null;
  const latE7 = obj.latitudeE7 ?? obj.latE7;
  const lngE7 = obj.longitudeE7 ?? obj.lngE7;
  const lat = latE7 != null ? e7(latE7, true) : e7(obj.latitude ?? obj.lat, false);
  const lng = lngE7 != null ? e7(lngE7, true) : e7(obj.longitude ?? obj.lng ?? obj.lon, false);
  if (lat == null || lng == null) return null;
  const alt = e7(obj.altitude ?? obj.alt, false);
  return { lat, lng, alt };
}

const GEO_KEYS = /^(geoData|geoDataExif|geoLocation|location|gpsLocation|geo|exifLocation|inferredLocation|latLng|position)$/i;

/** Walk the whole record for coordinate objects (the Photos record has no fixed spot for them). */
function findGeo(root: Json, out: SidecarGeo[], zero: string[]): void {
  const seen = new Set<Json>();
  const walk = (node: Json, path: string, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 12 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.slice(0, 50).forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
      return;
    }
    const key = path.split('.').pop() || '';
    const g = geoFrom(node);
    if (g && (GEO_KEYS.test(key.replace(/\[\d+\]$/, '')) || path === '')) {
      if (g.lat === 0 && g.lng === 0) zero.push(path || '(root)');
      else if (g.lat >= -90 && g.lat <= 90 && g.lng >= -180 && g.lng <= 180) {
        out.push({ label: geoLabel(key), field: path || '(root)', lat: g.lat, lng: g.lng, alt: g.alt });
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object') walk(v, path ? `${path}.${k}` : k, depth + 1);
    }
  };
  walk(root, '', 0);
}

function geoLabel(key: string): string {
  if (/exif/i.test(key)) return "Location from the photo's own metadata";
  if (/^geoData$/i.test(key)) return 'Location';
  return 'Location (other record field)';
}

export function detectSidecarFormat(data: Json): SidecarFormat {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'unknown';
  if (['photoTimestamps', 'photoMetadata', 'photosIdentifiers', 'deletedPhotos', 'photoTextFields', 'photoFilterConfigurations'].some(k => k in data)) {
    return 'photos-record';
  }
  if (['photoTakenTime', 'geoData', 'geoDataExif', 'googlePhotosOrigin', 'creationTime', 'imageViews'].some(k => k in data) || ('title' in data && 'url' in data)) {
    return 'takeout';
  }
  return 'unknown';
}

function addTime(out: SidecarTime[], data: Json, field: string, label: string, unit?: SidecarTime['unit']): SidecarTime | null {
  const raw = get(data, field);
  const value = raw && typeof raw === 'object' ? raw.timestamp : raw;
  if (value == null || value === '') return null;
  const u = unit || (raw && typeof raw === 'object' ? 'seconds' : unitForField(field));
  const iso = epochToIso(value, u);
  const item: SidecarTime = { label, field: raw && typeof raw === 'object' ? `${field}.timestamp` : field, raw: String(value), unit: u, iso };
  out.push(item);
  return item;
}

/** "UPLOAD_COMPLETE" -> "Upload complete". Other text is left alone. */
export function friendlyValue(value: string): string {
  if (!/^[A-Z0-9_]+$/.test(value) || !/[A-Z]/.test(value)) return value;
  if (!value.includes('_') && !/^[A-Z]{5,}$/.test(value)) return value;
  const words = value.toLowerCase().split('_').filter(Boolean).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function addFact(out: SidecarFact[], data: Json, field: string, label: string, kind?: SidecarFact['kind'], map?: (v: string) => string): void {
  const value = text(get(data, field));
  if (value == null) return;
  const shown = map ? map(value) : (kind === 'ip' || kind === 'url' ? value : friendlyValue(value));
  out.push({ label, field, value: shown, ...(shown !== value ? { raw: value } : {}), ...(kind ? { kind } : {}) });
}

function msDuration(raw: string): string {
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0) return raw;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const clock = h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return `${clock} (${raw} ms)`;
}

function parseRecord(data: Json, info: GoogleSidecarInfo): void {
  const H = 'photoTimestamps.photo.header';
  const capture = addTime(info.times, data, `${H}.clientCaptureTimeMs`, 'Captured');
  addTime(info.times, data, `${H}.originalUploadTimestampMs`, 'Uploaded to Google');
  addTime(info.times, data, 'photoMetadata.photo.origin.uploadTime', 'Uploaded to Google (server record)', 'iso');
  addTime(info.times, data, `${H}.creationTimeMs`, 'Created at Google');
  if (!get(data, `${H}.creationTimeMs`)) addTime(info.times, data, `${H}.creationTime`, 'Created at Google');
  const stamp = addTime(info.times, data, `${H}.timeStamp`, 'Photo time');
  addTime(info.times, data, `${H}.modTimeUs`, 'Last modified');
  addTime(info.times, data, `${H}.imageModTimeUs`, 'Image changed');
  addTime(info.times, data, `${H}.asyncCreateCompleteTimeMs`, 'Google finished processing');
  addTime(info.times, data, 'photoTimestamps.photo.modTimestamp', 'Record changed', 'iso');
  addTime(info.times, data, 'photoTimestamps.photo.criticalUpdateTimestamp', 'Record last major change', 'iso');
  addTime(info.times, data, 'photosIdentifiers.photo.video.video.metadataTimestampSec', 'Time in the video');
  const off = Number(get(data, `${H}.timeZoneOffsetSec`));
  info.tzOffsetSec = Number.isFinite(off) && get(data, `${H}.timeZoneOffsetSec`) != null ? off : null;
  const list = get(data, `${H}.timeStampInfoList`);
  if (Array.isArray(list)) {
    list.forEach((entry: Json, i: number) => {
      const raw = text(entry?.uncorrectedTimestamp ?? entry?.timestamp);
      info.timeStampInfo.push({
        field: `${H}.timeStampInfoList[${i}]`,
        source: text(entry?.source) || 'unknown',
        raw: raw || '',
        iso: raw ? epochToIso(raw, unitForField('uncorrectedTimestamp')) : null,
      });
    });
  }
  info.capture = (capture?.iso ? capture : null) || (stamp?.iso ? stamp : null) || info.times.find(t => t.field.endsWith('creationTimeMs') && t.iso) || null;

  const T = 'photoTextFields.photo.header';
  info.title = text(get(data, `${T}.title`));
  info.description = text(get(data, `${T}.description`));

  const M = 'photoMetadata.photo';
  const make = text(get(data, `${M}.body.uploadDeviceInfo.manufacturer`));
  const model = text(get(data, `${M}.body.uploadDeviceInfo.model`));
  if (make || model) info.source.push({ label: 'Device', field: `${M}.body.uploadDeviceInfo`, value: [make, model].filter(Boolean).join(' ') });
  addFact(info.source, data, `${M}.appSource.androidPackageName`, 'App');
  addFact(info.source, data, `${M}.uploadInfo.backupMethod`, 'Backup method');
  addFact(info.source, data, `${M}.header.uploadIpAddress`, 'Upload IP', 'ip');
  addFact(info.source, data, `${M}.header.heritage`, 'Origin type');
  const cam = text(get(data, `${M}.captureInfo.systemCameraStatus`));
  const screen = text(get(data, `${M}.captureInfo.localScreenCaptureStatus`));
  if (cam) info.source.push({ label: 'Camera flag', field: `${M}.captureInfo.systemCameraStatus`, value: friendlyValue(cam), raw: cam });
  if (screen) info.source.push({ label: 'Screen capture flag', field: `${M}.captureInfo.localScreenCaptureStatus`, value: friendlyValue(screen), raw: screen });
  if (cam || screen) {
    const isScreen = !!screen && !/NOT|UNKNOWN|UNSPECIFIED/i.test(screen);
    const isCamera = !!cam && !/NOT|UNKNOWN|UNSPECIFIED/i.test(cam);
    const verdict = isScreen ? 'Screen capture or screen recording' : isCamera ? 'Device camera' : 'Not marked as camera or screen capture';
    info.source.push({ label: 'Made with', field: `${M}.captureInfo`, value: verdict });
  }
  info.uploadIp = text(get(data, `${M}.header.uploadIpAddress`));

  const D = 'deletedPhotos.photo.deleted';
  const del = get(data, D);
  const hardRaw = get(data, `${H}.hardDeletionTimeMs`);
  if (del && typeof del === 'object') {
    info.deleted = {
      deleteSource: text(get(data, `${D}.tombstoneSourceInfo.deleteSource`)),
      deleteTimeIso: epochToIso(get(data, `${D}.tombstoneSourceInfo.deleteTimeMs`), 'milliseconds'),
      hardDeletionIso: epochToIso(hardRaw, 'milliseconds'),
      eligibleForUndelete: bool(get(data, `${D}.eligibleForUndelete`)),
    };
    info.chips.push('Deleted');
    addFact(info.status, data, `${D}.tombstoneSourceInfo.deleteSource`, 'Deleted by');
    const dt = get(data, `${D}.tombstoneSourceInfo.deleteTimeMs`);
    if (dt != null) info.status.push({ label: 'Deleted', field: `${D}.tombstoneSourceInfo.deleteTimeMs`, value: String(dt), kind: 'time', iso: info.deleted.deleteTimeIso });
    if (info.deleted.eligibleForUndelete != null) info.status.push({ label: 'Can be restored', field: `${D}.eligibleForUndelete`, value: info.deleted.eligibleForUndelete ? 'Yes' : 'No' });
  }
  if (hardRaw != null) info.status.push({ label: 'Permanently removed after', field: `${H}.hardDeletionTimeMs`, value: String(hardRaw), kind: 'time', iso: epochToIso(hardRaw, 'milliseconds') });
  addFact(info.status, data, `${M}.header.uploadStatus`, 'Upload status');
  addFact(info.status, data, `${M}.mainGridNonVisibility`, 'Main photo grid');
  addFact(info.status, data, `${T}.localFolderName`, 'Device folder');
  const grid = text(get(data, `${M}.mainGridNonVisibility`));
  if (grid && /HIDDEN|NOT_VISIBLE|INVISIBLE|ARCHIV/i.test(grid)) info.chips.push('Hidden from grid');

  const V = 'photosIdentifiers.photo.video.video';
  const dur = text(get(data, `${V}.originalDurationMs`)) || text(get(data, `${V}.duration`));
  if (dur) info.details.push({ label: 'Duration', field: get(data, `${V}.originalDurationMs`) != null ? `${V}.originalDurationMs` : `${V}.duration`, value: msDuration(dur) });
  const w = text(get(data, `${V}.originalWidth`)) || text(get(data, `${M}.header.width`));
  const h = text(get(data, `${V}.originalHeight`)) || text(get(data, `${M}.header.height`));
  if (w && h) info.details.push({ label: 'Resolution', field: get(data, `${V}.originalWidth`) != null ? `${V}.originalWidth/originalHeight` : `${M}.header.width/height`, value: `${w} × ${h}` });
  addFact(info.details, data, `${V}.originalFormat`, 'Original format');
  addFact(info.details, data, `${V}.videoCodec`, 'Video codec');
  addFact(info.details, data, `${V}.audioCodec`, 'Audio codec');
  addFact(info.details, data, `${V}.frameRate`, 'Frame rate');
  const streams = get(data, 'photosIdentifiers.photo.video.uploadStreamInfo');
  if (Array.isArray(streams) && streams[0]?.mimeType) info.details.push({ label: 'File type', field: 'photosIdentifiers.photo.video.uploadStreamInfo[0].mimeType', value: String(streams[0].mimeType) });
  addFact(info.details, data, `${M}.header.size`, 'Size in bytes');
  addFact(info.details, data, `${M}.header.exifOrientation`, 'Orientation');
  addFact(info.details, data, 'photosIdentifiers.photo.video.slowMotionMode', 'Slow motion');
  const geoFlag = bool(get(data, `${V}.originalMetadata.hasGeoData`));
  if (geoFlag != null) {
    info.hasGeoData = geoFlag;
    info.details.push({ label: 'Location in metadata', field: `${V}.originalMetadata.hasGeoData`, value: geoFlag ? 'Yes' : 'No location in metadata' });
  }
}

function parseTakeout(data: Json, info: GoogleSidecarInfo): void {
  info.title = text(data.title);
  info.description = text(data.description);
  const taken = addTime(info.times, data, 'photoTakenTime', 'Captured');
  const created = addTime(info.times, data, 'creationTime', 'Created at Google');
  addTime(info.times, data, 'photoLastModifiedTime', 'Last modified');
  addTime(info.times, data, 'modificationTime', 'Last modified');
  info.capture = (taken?.iso ? taken : null) || (created?.iso ? created : null);

  const O = 'googlePhotosOrigin';
  addFact(info.source, data, `${O}.mobileUpload.deviceType`, 'Device type');
  addFact(info.source, data, `${O}.mobileUpload.deviceFolder.localFolderName`, 'Device folder');
  if (get(data, `${O}.webUpload`)) info.source.push({ label: 'Uploaded from', field: `${O}.webUpload`, value: 'Web upload' });
  if (get(data, `${O}.driveDesktopUploader`)) info.source.push({ label: 'Uploaded from', field: `${O}.driveDesktopUploader`, value: 'Drive desktop uploader' });
  if (get(data, `${O}.fromPartnerSharing`)) info.source.push({ label: 'Uploaded from', field: `${O}.fromPartnerSharing`, value: 'Partner sharing' });
  if (get(data, `${O}.fromSharedAlbum`)) info.source.push({ label: 'Uploaded from', field: `${O}.fromSharedAlbum`, value: 'Shared album' });
  addFact(info.source, data, `${O}.composition.type`, 'Made by Google Photos');
  addFact(info.source, data, 'appSource.androidPackageName', 'App');
  addFact(info.source, data, 'url', 'Link', 'url');
  if (Array.isArray(data.people)) {
    info.people = data.people.map((p: Json) => text(p?.name)).filter(Boolean) as string[];
    if (info.people.length) info.source.push({ label: 'People', field: 'people[].name', value: info.people.join(', ') });
  }
  addFact(info.status, data, 'imageViews', 'Views');
  for (const [key, label] of [['trashed', 'Trashed'], ['archived', 'Archived'], ['favorited', 'Favorite'], ['inLockedFolder', 'In Locked Folder'], ['shared', 'Shared']] as const) {
    const flag = bool(data[key]);
    if (flag != null) {
      info.status.push({ label, field: key, value: flag ? 'Yes' : 'No' });
      if (flag) info.chips.push(label);
    }
  }
  if (Array.isArray(data.sharedAlbumComments) && data.sharedAlbumComments.length) {
    info.status.push({ label: 'Shared album comments', field: 'sharedAlbumComments', value: String(data.sharedAlbumComments.length) });
    if (!info.chips.includes('Shared')) info.chips.push('Shared');
  }
  if (bool(data.trashed)) info.deleted = { deleteSource: 'Trash', deleteTimeIso: null, hardDeletionIso: null, eligibleForUndelete: null };
}

/** Parse sidecar JSON text. Returns null when the text is not a JSON object. */
export function parseGoogleSidecar(raw: string | Json): GoogleSidecarInfo | null {
  let data: Json = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { return null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const info: GoogleSidecarInfo = {
    format: detectSidecarFormat(data),
    title: null, description: null, times: [], timeStampInfo: [], tzOffsetSec: null,
    geo: [], zeroGeoFields: [], hasGeoData: null, source: [], status: [], details: [],
    deleted: null, chips: [], people: [], uploadIp: null, capture: null, location: null,
  };
  if (info.format === 'photos-record') parseRecord(data, info);
  else parseTakeout(data, info);
  findGeo(data, info.geo, info.zeroGeoFields);
  // geoData (what Google settled on) first, then the file's own EXIF copy, then anything else.
  const rank = (g: SidecarGeo) => (/(^|\.)geoData$/.test(g.field) ? 0 : /geoDataExif$/.test(g.field) ? 1 : 2);
  info.geo.sort((a, b) => rank(a) - rank(b));
  info.location = info.geo[0] || null;
  if (info.hasGeoData == null && info.format === 'takeout') info.hasGeoData = info.geo.length > 0;
  return info;
}

/* ---------------- pairing ---------------- */

export interface SidecarPairFile {
  name: string;
  relativePath?: string | null;
  isMedia?: boolean;
  provider?: string | null;
}

function keyOf(file: SidecarPairFile): string {
  const rel = (file.relativePath || '').replace(/\\/g, '/');
  const full = rel ? (rel.toLowerCase().endsWith(file.name.toLowerCase()) ? rel : `${rel.replace(/\/$/, '')}/${file.name}`) : file.name;
  return full.toLowerCase();
}

function dirOf(key: string): string {
  const i = key.lastIndexOf('/');
  return i >= 0 ? key.slice(0, i) : '';
}

/** A JSON file whose name says it describes a photo or video (exact or truncated/renamed). */
export function looksLikeMediaSidecar(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.json')) return false;
  const stem = name.slice(0, -5);
  if (MEDIA_EXT.test(stem)) return true;
  if (/supplemental|\.supp?l?e?m?-?\w*$/i.test(stem) && /\.(jpe?g|png|gif|heic|heif|webp|tiff?|dng|mp4|mov|m4v|3gp|avi|mkv|webm)/i.test(stem)) return true;
  return /\.(jpe?g|png|gif|heic|heif|webp|tiff?|dng|mp4|mov|m4v|3gp|avi|mkv|webm)(\(\d+\)|\.[^/]*)$/i.test(stem);
}

/** Exact media name of a JSON sidecar ("IMG_1.jpg.json" -> "IMG_1.jpg"), or null. */
export function mediaNameForSidecar(name: string): string | null {
  if (!/\.json$/i.test(name)) return null;
  const stem = name.slice(0, -5);
  return MEDIA_EXT.test(stem) ? stem : null;
}

/** Album-level JSON in a Google Photos folder; never a per-file sidecar. */
const ALBUM_JSON = /^(metadata|print-subscriptions|shared_album_comments|user-generated-memory-titles)(\(\d+\))?\.json$/i;

export interface SidecarPairing<F extends SidecarPairFile> {
  /** Media key -> its exact sidecar. */
  byMedia: Map<string, F>;
  /** JSON keys that were paired with a media file. */
  pairedJson: Set<string>;
  /** JSON files that look like media sidecars but have no exact media match. */
  unpairedJson: F[];
  /** Media files in a folder that has sidecars, with no exact "<name>.json". */
  mediaWithoutJson: F[];
}

export function sidecarFileKey(file: SidecarPairFile): string {
  return keyOf(file);
}

/** Pair each media file with "<media name>.json" in the same folder. Exact (case-insensitive) only. */
export function pairGoogleSidecars<F extends SidecarPairFile>(files: readonly F[]): SidecarPairing<F> {
  const json = new Map<string, F>();
  const candidates: Array<{ key: string; file: F }> = [];
  const sidecarDirs = new Set<string>();
  const mediaDirs = new Set<string>();
  for (const file of files) if (file.isMedia) mediaDirs.add(dirOf(keyOf(file)));
  for (const file of files) {
    if (file.isMedia || !/\.json$/i.test(file.name)) continue;
    const key = keyOf(file);
    json.set(key, file);
    // Named like a media sidecar, or any other JSON sitting next to media that is not
    // an album file (Google shortens long sidecar names, dropping the extension).
    if (looksLikeMediaSidecar(file.name) || (mediaDirs.has(dirOf(key)) && !ALBUM_JSON.test(file.name))) {
      candidates.push({ key, file });
      sidecarDirs.add(dirOf(key));
    }
  }
  const byMedia = new Map<string, F>();
  const pairedJson = new Set<string>();
  const mediaWithoutJson: F[] = [];
  for (const file of files) {
    if (!file.isMedia) continue;
    const key = keyOf(file);
    const hit = json.get(`${key}.json`);
    if (hit) {
      byMedia.set(key, hit);
      pairedJson.add(`${key}.json`);
    } else if (sidecarDirs.has(dirOf(key))) {
      mediaWithoutJson.push(file);
    }
  }
  const unpairedJson = candidates.filter(c => !pairedJson.has(c.key)).map(c => c.file);
  return { byMedia, pairedJson, unpairedJson, mediaWithoutJson };
}

/* ---------------- display ---------------- */

function offsetLabel(sec: number): string {
  const sign = sec < 0 ? '-' : '+';
  const abs = Math.abs(sec);
  return `UTC${sign}${String(Math.floor(abs / 3600)).padStart(2, '0')}:${String(Math.floor((abs % 3600) / 60)).padStart(2, '0')}`;
}

function wall(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '');
}

export function formatInZone(iso: string, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short',
    }).formatToParts(new Date(iso));
    const v = (t: string) => parts.find(p => p.type === t)?.value || '';
    return `${v('year')}-${v('month')}-${v('day')} ${v('hour') === '24' ? '00' : v('hour')}:${v('minute')}:${v('second')} ${v('timeZoneName')}`;
  } catch {
    return iso;
  }
}

/** One line per zone: UTC, the device's own offset (when recorded), and the case time zone. */
export function sidecarTimeLines(iso: string | null, tzOffsetSec: number | null, caseTimeZone?: string): string[] {
  if (!iso) return [];
  const ms = Date.parse(iso);
  const lines = [`${wall(ms)} UTC`];
  if (tzOffsetSec != null) lines.push(`${wall(ms + tzOffsetSec * 1000)} (device offset ${offsetLabel(tzOffsetSec)})`);
  if (caseTimeZone && caseTimeZone !== 'UTC') lines.push(`${formatInZone(iso, caseTimeZone)} (case zone ${caseTimeZone})`);
  return lines;
}
