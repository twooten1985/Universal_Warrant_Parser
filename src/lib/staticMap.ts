/**
 * Offline location map for the HTML and PDF reports.
 * Everything is drawn from the coordinates (and optional bundled boundary lines).
 * No map tiles are downloaded, so the map is never blank when the machine is offline.
 * Pure geometry: no fs, safe in the browser bundle. The PDF writer and the SVG
 * writer both draw the same StaticMap, so the two reports match.
 */

export interface StaticMapPoint {
  lat: number;
  lng: number;
  label: string;
  cardId?: string;
  capturedAt?: string;
}

/** Boundary lines in longitude/latitude. Rings are [lng, lat] pairs. */
export interface StaticBasemapLayer {
  kind: 'land' | 'country' | 'state' | 'county';
  /** Filled polygons (land) or stroked lines (borders). */
  mode: 'fill' | 'line';
  rings: Array<Array<[number, number]>>;
}

export interface StaticBasemap {
  layers: StaticBasemapLayer[];
  attribution: string;
}

export interface StaticMapPath {
  d: string;
  fill: string;
  stroke: string;
  width: number;
  dash?: [number, number];
}

export interface StaticMapLabel {
  x: number;
  y: number;
  text: string;
  anchor: 'start' | 'middle' | 'end';
}

export interface StaticMapMarker {
  n: number;
  x: number;
  y: number;
  lat: number;
  lng: number;
  count: number;
  label: string;
  cardId: string;
  /** Indexes into the points array given to planStaticMap. */
  members: number[];
}

export interface StaticMap {
  width: number;
  height: number;
  bbox: { minLat: number; maxLat: number; minLng: number; maxLng: number };
  background: string;
  paths: StaticMapPath[];
  gridLabels: StaticMapLabel[];
  markers: StaticMapMarker[];
  scale: { x: number; y: number; length: number; text: string };
  attribution: string;
  plotted: number;
  total: number;
}

const WATER = '#dce8f2';
const LAND = '#f3f1ea';
const MARKER = '#c0392b';

export function validPoint(lat: unknown, lng: unknown): boolean {
  const a = Number(lat);
  const b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 85 && Math.abs(b) <= 180 && !(a === 0 && b === 0);
}

const mercY = (lat: number) => {
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + r / 2));
};
const invMercY = (y: number) => (Math.atan(Math.sinh(y)) * 180) / Math.PI;

function niceStep(span: number, target: number): number {
  const steps = [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 45, 60];
  const raw = span / target;
  for (const step of steps) if (step >= raw) return step;
  return 90;
}

function decimalsFor(step: number): number {
  if (step >= 1) return 0;
  return Math.min(4, Math.ceil(-Math.log10(step)));
}

function niceDistance(meters: number): { meters: number; text: string } {
  // Miles first (US agencies), with kilometres alongside.
  const mile = 1609.344;
  const options = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500];
  let best = options[0];
  for (const m of options) if (m * mile <= meters) best = m;
  const km = (best * mile) / 1000;
  const kmText = km < 1 ? `${Math.round(km * 1000)} m` : `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  return { meters: best * mile, text: `${best} mi (${kmText})` };
}

/** Project, cluster, and lay out everything the map shows. */
export function planStaticMap(
  points: StaticMapPoint[],
  options: { width?: number; height?: number; basemap?: StaticBasemap | null; clusterPx?: number } = {}
): StaticMap {
  const width = options.width || 800;
  const height = options.height || 440;
  const clusterPx = options.clusterPx || 16;
  const valid: Array<{ p: StaticMapPoint; i: number }> = [];
  for (let i = 0; i < points.length; i++) {
    if (validPoint(points[i].lat, points[i].lng)) valid.push({ p: points[i], i });
  }
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (const { p } of valid) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  if (!valid.length) {
    minLat = 24; maxLat = 50; minLng = -125; maxLng = -66;
  }
  // Pad, and never zoom closer than about a kilometre across.
  const minSpan = 0.01;
  let latSpan = Math.max(maxLat - minLat, minSpan);
  let lngSpan = Math.max(maxLng - minLng, minSpan);
  const cLat = (minLat + maxLat) / 2;
  const cLng = (minLng + maxLng) / 2;
  latSpan *= 1.4;
  lngSpan *= 1.4;
  // Fit the box to the output aspect ratio in Mercator units.
  let x0 = cLng - lngSpan / 2;
  let x1 = cLng + lngSpan / 2;
  let y0 = mercY(cLat - latSpan / 2);
  let y1 = mercY(cLat + latSpan / 2);
  const toRad = Math.PI / 180;
  const wUnits = (x1 - x0) * toRad;
  const hUnits = y1 - y0;
  const aspect = width / height;
  if (wUnits / hUnits > aspect) {
    const want = wUnits / aspect;
    const mid = (y0 + y1) / 2;
    y0 = mid - want / 2;
    y1 = mid + want / 2;
  } else {
    const want = (hUnits * aspect) / toRad;
    const mid = (x0 + x1) / 2;
    x0 = mid - want / 2;
    x1 = mid + want / 2;
  }
  const bbox = { minLat: invMercY(y0), maxLat: invMercY(y1), minLng: x0, maxLng: x1 };
  const px = (lng: number) => ((lng - x0) / (x1 - x0)) * width;
  const py = (lat: number) => ((y1 - mercY(lat)) / (y1 - y0)) * height;

  const paths: StaticMapPath[] = [];
  const basemap = options.basemap;
  if (basemap) {
    for (const layer of basemap.layers) {
      const parts: string[] = [];
      for (const ring of layer.rings) {
        if (ring.length < 2) continue;
        let rMinX = 999, rMaxX = -999, rMinY = 999, rMaxY = -999;
        for (const [lng, lat] of ring) {
          if (lng < rMinX) rMinX = lng;
          if (lng > rMaxX) rMaxX = lng;
          if (lat < rMinY) rMinY = lat;
          if (lat > rMaxY) rMaxY = lat;
        }
        if (rMaxX < bbox.minLng || rMinX > bbox.maxLng || rMaxY < bbox.minLat || rMinY > bbox.maxLat) continue;
        let d = '';
        let lastX = NaN, lastY = NaN;
        for (let k = 0; k < ring.length; k++) {
          const x = px(ring[k][0]);
          const y = py(ring[k][1]);
          if (k > 0 && Math.abs(x - lastX) < 0.4 && Math.abs(y - lastY) < 0.4 && k < ring.length - 1) continue;
          d += `${k === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
          lastX = x;
          lastY = y;
        }
        if (layer.mode === 'fill') d += 'Z';
        parts.push(d);
      }
      if (!parts.length) continue;
      const d = parts.join('');
      if (layer.kind === 'land') paths.push({ d, fill: LAND, stroke: '#b9b4a6', width: 0.8 });
      else if (layer.kind === 'country') paths.push({ d, fill: 'none', stroke: '#8a8577', width: 1.2 });
      else if (layer.kind === 'state') paths.push({ d, fill: 'none', stroke: '#9b9585', width: 1, dash: [5, 3] });
      else paths.push({ d, fill: 'none', stroke: '#c9c3b3', width: 0.6 });
    }
  }

  // Graticule
  const gridLabels: StaticMapLabel[] = [];
  const latStep = niceStep(bbox.maxLat - bbox.minLat, 5);
  const lngStep = niceStep(bbox.maxLng - bbox.minLng, 6);
  let grid = '';
  const latDec = decimalsFor(latStep);
  const lngDec = decimalsFor(lngStep);
  for (let lat = Math.ceil(bbox.minLat / latStep) * latStep; lat <= bbox.maxLat; lat += latStep) {
    const y = py(lat);
    grid += `M0 ${y.toFixed(1)}L${width} ${y.toFixed(1)}`;
    gridLabels.push({ x: 4, y: y - 3, text: `${Math.abs(lat).toFixed(latDec)}°${lat >= 0 ? 'N' : 'S'}`, anchor: 'start' });
  }
  for (let lng = Math.ceil(bbox.minLng / lngStep) * lngStep; lng <= bbox.maxLng; lng += lngStep) {
    const x = px(lng);
    grid += `M${x.toFixed(1)} 0L${x.toFixed(1)} ${height}`;
    gridLabels.push({ x: x + 3, y: height - 5, text: `${Math.abs(lng).toFixed(lngDec)}°${lng >= 0 ? 'E' : 'W'}`, anchor: 'start' });
  }
  if (grid) paths.push({ d: grid, fill: 'none', stroke: '#7f8c9a', width: 0.5, dash: [2, 3] });

  // Cluster points that would sit on top of each other.
  const buckets = new Map<string, StaticMapMarker>();
  for (const { p, i } of valid) {
    const x = px(p.lng);
    const y = py(p.lat);
    const key = `${Math.floor(x / clusterPx)}:${Math.floor(y / clusterPx)}`;
    const found = buckets.get(key);
    if (found) {
      found.count += 1;
      found.members.push(i);
      found.x += (x - found.x) / found.count;
      found.y += (y - found.y) / found.count;
      found.lat += (p.lat - found.lat) / found.count;
      found.lng += (p.lng - found.lng) / found.count;
      if (!found.cardId && p.cardId) found.cardId = p.cardId;
    } else {
      buckets.set(key, { n: 0, x, y, lat: p.lat, lng: p.lng, count: 1, label: p.label || 'Location', cardId: p.cardId || '', members: [i] });
    }
  }
  // Numbered in list order so the table under the map reads 1, 2, 3...
  const markers = [...buckets.values()].sort((a, b) => a.members[0] - b.members[0]);
  markers.forEach((marker, index) => { marker.n = index + 1; });

  // Scale bar about a fifth of the width.
  const metersPerDegLng = 111320 * Math.cos((((bbox.minLat + bbox.maxLat) / 2) * Math.PI) / 180);
  const metersAcross = (bbox.maxLng - bbox.minLng) * metersPerDegLng;
  const nice = niceDistance(metersAcross / 5);
  const scaleLen = (nice.meters / metersAcross) * width;

  return {
    width,
    height,
    bbox,
    background: basemap ? WATER : LAND,
    paths,
    gridLabels,
    markers,
    scale: { x: width - scaleLen - 14, y: height - 22, length: scaleLen, text: nice.text },
    attribution: basemap ? basemap.attribution : 'Drawn from the coordinates only.',
    plotted: valid.length,
    total: points.length,
  };
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
}

export const MARKER_COLOR = MARKER;

/** Marker radius grows a little with the number of points it stands for. */
export function markerRadius(count: number): number {
  return count <= 1 ? 7 : Math.min(15, 8 + Math.log10(count) * 3);
}

/** Inline SVG for the HTML report. Markers link to their record when there is one. */
export function staticMapSvg(map: StaticMap): string {
  const paths = map.paths.map(p => `<path d="${p.d}" fill="${p.fill}" stroke="${p.stroke}" stroke-width="${p.width}"${p.dash ? ` stroke-dasharray="${p.dash.join(' ')}"` : ''} vector-effect="non-scaling-stroke"/>`).join('');
  const labels = map.gridLabels.map(l => `<text x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}" class="glbl">${esc(l.text)}</text>`).join('');
  const markers = map.markers.map(m => {
    const r = markerRadius(m.count);
    const href = m.cardId ? `#${m.cardId}` : `#loc-${m.n}`;
    const title = m.count > 1 ? `${m.count} locations near ${m.lat.toFixed(5)}, ${m.lng.toFixed(5)}` : `${m.label} (${m.lat.toFixed(5)}, ${m.lng.toFixed(5)})`;
    return `<a href="${esc(href)}"><g class="mk"><circle cx="${m.x.toFixed(1)}" cy="${m.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${MARKER}" stroke="#fff" stroke-width="1.6"/><text x="${m.x.toFixed(1)}" y="${(m.y + 3.2).toFixed(1)}" text-anchor="middle" class="mkn">${m.n}</text><title>${esc(title)}</title></g></a>`;
  }).join('');
  const s = map.scale;
  const scale = `<g class="scale"><rect x="${(s.x - 6).toFixed(1)}" y="${(s.y - 14).toFixed(1)}" width="${(s.length + 12).toFixed(1)}" height="26" fill="#fff" fill-opacity="0.85" rx="3"/><path d="M${s.x.toFixed(1)} ${(s.y + 4).toFixed(1)}h${s.length.toFixed(1)}M${s.x.toFixed(1)} ${s.y.toFixed(1)}v8M${(s.x + s.length).toFixed(1)} ${s.y.toFixed(1)}v8" stroke="#1a1d24" stroke-width="2" fill="none"/><text x="${(s.x + s.length / 2).toFixed(1)}" y="${(s.y - 3).toFixed(1)}" text-anchor="middle" class="glbl">${esc(s.text)}</text></g>`;
  const north = `<g class="north"><path d="M${map.width - 24} 14l7 18h-14z" fill="#1a1d24"/><text x="${map.width - 24}" y="44" text-anchor="middle" class="glbl">N</text></g>`;
  return `<svg class="plotmap" data-map="static" viewBox="0 0 ${map.width} ${map.height}" width="${map.width}" height="${map.height}" role="img" aria-label="Location map, ${map.markers.length} markers for ${map.plotted} points"><style>.glbl{font:10px system-ui,sans-serif;fill:#3d4450}.mkn{font:bold 9px system-ui,sans-serif;fill:#fff;pointer-events:none}</style><defs><clipPath id="mapclip"><rect width="${map.width}" height="${map.height}"/></clipPath></defs><rect width="${map.width}" height="${map.height}" fill="${map.background}"/><g clip-path="url(#mapclip)">${paths}</g>${labels}${markers}${scale}${north}</svg>`;
}
