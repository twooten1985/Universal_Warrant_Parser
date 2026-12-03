/**
 * Tagged map points as exhibits.
 *
 * The Locations tab tags a point under locationTagKey(point). A point that came from a parsed
 * record uses that record's id, so it is already an exhibit. Every other point (photo/video GPS,
 * stored location rows, IP lookups) has no record behind it, and the exhibit list, CSV/ZIP export
 * and case report only turn a non-record tag into an exhibit when the tag carries `meta`.
 * These helpers build that meta from the point, and fill it in for tags saved before it existed.
 */
import type { ExhibitMeta, TagEntry } from './exhibits';
import type { CaseReportLocation } from './caseReportHtml';
import { coordSourceLabel, kindLabel, validLatLng, type LocationKind } from './locationRecord';
import { locationTagKey, type LocationTagInput } from './locationTag';

export interface LocationExhibitPoint extends LocationTagInput {
  kind: LocationKind;
  lat: number;
  lng: number;
  title?: string | null;
  capturedAt?: string | null;
  device?: string | null;
  mediaName?: string | null;
}

export function locationExhibitMeta(point: LocationExhibitPoint): ExhibitMeta {
  const where = `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
  const what = point.kind === 'ip' ? `IP ${point.title || point.fileName || ''}`.trim() : (point.fileName || point.title || '');
  const how = point.kind === 'ip' ? 'IP geolocation (approximate)' : coordSourceLabel(point.coordSource);
  const path = point.kind === 'ip' ? '' : (point.filePath || point.recordPath || point.fileName || '');
  return {
    source: `Locations · ${kindLabel(point.kind)}`,
    kind: 'location',
    locationKind: point.kind,
    path: path || undefined,
    timestamp: point.capturedAt || undefined,
    description: [`Location ${where}`, how, what].filter(Boolean).join(' · '),
    lat: point.lat,
    lng: point.lng,
    ...(point.device ? { device: point.device } : {}),
  };
}

/**
 * Tags with location meta filled in for every tagged map point that is not a parsed record.
 * Returns the same object when nothing needed filling, so React memo chains stay stable.
 */
export function withLocationTagMeta<T extends Record<string, TagEntry | undefined>>(
  tags: T,
  points: LocationExhibitPoint[],
  eventIds: Set<string>
): T {
  let next: Record<string, TagEntry | undefined> | null = null;
  for (const point of points) {
    const key = locationTagKey(point);
    const tag = tags[key];
    if (!tag?.tagged || eventIds.has(key)) continue;
    if (tag.meta && tag.meta.kind === 'location' && tag.meta.lat != null) continue;
    if (!next) next = { ...tags };
    next[key] = { ...tag, meta: { ...locationExhibitMeta(point), ...(tag.meta || {}) } };
  }
  return (next || tags) as T;
}

/**
 * Report rows for tagged points that only exist in tag meta (for example an IP lookup point,
 * which the window never saves as a location row). Points already in `existing` are skipped.
 */
export function taggedLocationsFromTags(
  tags: Record<string, TagEntry | undefined>,
  existing: CaseReportLocation[]
): CaseReportLocation[] {
  const have = new Set(existing.map(point => point.tagKey).filter(Boolean) as string[]);
  const out: CaseReportLocation[] = [];
  for (const [key, tag] of Object.entries(tags || {})) {
    const m = tag?.meta;
    if (!tag?.tagged || !m || m.kind !== 'location' || have.has(key)) continue;
    const isIp = m.locationKind === 'ip';
    const lat = Number(m.lat);
    const lng = Number(m.lng);
    if (!validLatLng(lat, lng)) continue;
    out.push({
      lat,
      lng,
      label: isIp ? 'IP geolocation (approximate)' : (m.description || 'Location'),
      cardId: '',
      capturedAt: m.timestamp || '',
      tagKey: key,
      tagged: true,
    });
  }
  return out;
}
