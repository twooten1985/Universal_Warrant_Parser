/**
 * Server side: find a media file's exact Google sidecar ("<name>.json" in the
 * same folder, case-insensitive) and use its time and coordinates when the
 * media file's own metadata has none.
 */
import fs from 'fs';
import path from 'path';
import type { MediaLocation } from './locationRecord';
import { readMediaLocation } from './mediaLocation';
import { parseGoogleSidecar, SIDECAR_SOURCE, type GoogleSidecarInfo } from './googleSidecar';

export const MAX_SIDECAR_BYTES = 4 * 1024 * 1024;

const dirCache = new Map<string, { at: number; names: Map<string, string> }>();

function namesIn(dir: string): Map<string, string> {
  const hit = dirCache.get(dir);
  if (hit && Date.now() - hit.at < 30_000) return hit.names;
  const names = new Map<string, string>();
  try {
    for (const name of fs.readdirSync(dir)) if (/\.json$/i.test(name)) names.set(name.toLowerCase(), name);
  } catch {
    /* unreadable folder */
  }
  if (dirCache.size > 2000) dirCache.clear();
  dirCache.set(dir, { at: Date.now(), names });
  return names;
}

/** Absolute path of "<media name>.json" next to the media file, or null. */
export function findSidecarPath(mediaPath: string): string | null {
  if (!mediaPath) return null;
  const dir = path.dirname(mediaPath);
  const want = `${path.basename(mediaPath)}.json`.toLowerCase();
  const actual = namesIn(dir).get(want);
  if (!actual) return null;
  const full = path.join(dir, actual);
  try {
    return fs.statSync(full).isFile() ? full : null;
  } catch {
    return null;
  }
}

export function readSidecarText(jsonPath: string): string | null {
  try {
    const st = fs.statSync(jsonPath);
    if (!st.isFile() || st.size > MAX_SIDECAR_BYTES) return null;
    return fs.readFileSync(jsonPath, 'utf8');
  } catch {
    return null;
  }
}

export function readSidecarInfo(mediaPath: string): { path: string; info: GoogleSidecarInfo } | null {
  const jsonPath = findSidecarPath(mediaPath);
  if (!jsonPath) return null;
  const raw = readSidecarText(jsonPath);
  const info = raw ? parseGoogleSidecar(raw) : null;
  return info ? { path: jsonPath, info } : null;
}

export interface MediaLocationWithSource extends MediaLocation {
  /** Where capturedAt came from when it was not the file's own metadata. */
  capturedSource: string | null;
}

/**
 * The file's own metadata first. Anything it lacks (coordinates, capture time) is
 * taken from the exact sidecar and marked "google-sidecar".
 */
export function readMediaLocationWithSidecar(mediaPath: string): MediaLocationWithSource | null {
  const own = readMediaLocation(mediaPath);
  const base: MediaLocationWithSource = own
    ? { ...own, capturedSource: own.capturedAt ? 'media' : null }
    : { lat: null, lng: null, alt: null, capturedAt: null, device: null, coordSource: null, bytesRead: 0, capturedSource: null };
  const needGeo = base.lat == null || base.lng == null;
  const needTime = !base.capturedAt;
  if (!needGeo && !needTime) return own ? base : null;
  const side = readSidecarInfo(mediaPath);
  if (!side) return own ? base : null;
  if (needGeo && side.info.location) {
    base.lat = side.info.location.lat;
    base.lng = side.info.location.lng;
    base.alt = side.info.location.alt;
    base.coordSource = SIDECAR_SOURCE;
  }
  if (needTime && side.info.capture?.iso) {
    base.capturedAt = side.info.capture.iso;
    base.capturedSource = SIDECAR_SOURCE;
  }
  if (!base.device) {
    const dev = side.info.source.find(f => f.label === 'Device' || f.label === 'Device type');
    if (dev) base.device = dev.value;
  }
  return base;
}
