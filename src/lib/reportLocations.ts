/**
 * Report locations rebuilt from the saved case on the server, the same way the
 * Locations tab builds them in the window (media GPS, stored location rows, and
 * parsed records with coordinates). Used when the window did not send a list,
 * for example when the list was too large for one request.
 */
import type { CaseReportLocation } from './caseReportHtml';
import type { ForensicEvent } from '../types';
import { locationTagKey } from './locationTag';
import { mediaKindForSource, validLatLng } from './locationRecord';
import type { StoredLocation } from './caseDatabase';

export interface ReportLocationFile {
  name: string;
  relativePath?: string;
  sourcePath?: string | null;
  isMedia?: boolean;
  mediaType?: string | null;
  gps?: { lat: number; lng: number } | null;
  capturedAt?: string | null;
  coordSource?: string | null;
}

export function reportLocationsFromCase(
  files: ReportLocationFile[],
  stored: StoredLocation[],
  events: ForensicEvent[],
  tags: Record<string, { tagged?: boolean } | undefined>
): CaseReportLocation[] {
  const out: CaseReportLocation[] = [];
  const seen = new Set<string>();
  const push = (kind: string, lat: number, lng: number, label: string, fileName: string, recordPath: string, capturedAt: string, tagKey: string, eventId: string) => {
    if (!validLatLng(lat, lng)) return;
    const key = `${kind}|${fileName}|${recordPath}|${lat.toFixed(5)}|${lng.toFixed(5)}|${capturedAt}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ lat, lng, label: label || 'Location', cardId: '', capturedAt, eventId, tagKey, tagged: !!tags[tagKey]?.tagged });
  };
  for (const file of files) {
    if (!file.isMedia || !file.gps) continue;
    const kind = mediaKindForSource(file.coordSource, file.mediaType);
    const filePath = file.relativePath || file.sourcePath || '';
    const tagKey = locationTagKey({ id: `${file.relativePath || ''}-${file.name}`, kind, coordSource: file.coordSource, fileName: file.name, filePath });
    push(kind, Number(file.gps.lat), Number(file.gps.lng), file.coordSource === 'google-sidecar' ? `${file.name} (Google sidecar JSON)` : file.name, file.name, '', file.capturedAt || '', tagKey, '');
  }
  for (const row of stored) {
    const tagKey = locationTagKey({
      id: row.recordPath || row.fileName || `${row.lat},${row.lng}`,
      eventId: row.eventId,
      kind: row.kind,
      coordSource: row.coordSource,
      fileName: row.fileName,
      filePath: row.filePath,
      recordPath: row.recordPath,
    });
    if (row.kind === 'ip') continue;
    push(row.kind, Number(row.lat), Number(row.lng), row.fileName, row.fileName, row.recordPath || '', row.capturedAt || '', tagKey, row.eventId || '');
  }
  for (const evt of events) {
    const d = (evt.details || {}) as Record<string, unknown>;
    let lat: number | null = null;
    let lng: number | null = null;
    if (d.latitude != null && d.longitude != null) {
      lat = Number(d.latitude);
      lng = Number(d.longitude);
    } else if (d.lat != null && (d.lng != null || d.lon != null)) {
      lat = Number(d.lat);
      lng = Number(d.lng ?? d.lon);
    }
    if (lat == null || lng == null) continue;
    push('location-record', lat, lng, evt.sourceFile || evt.id, evt.sourceFile || '', evt.id, evt.timestamp || '', evt.id, evt.id);
  }
  return out;
}
