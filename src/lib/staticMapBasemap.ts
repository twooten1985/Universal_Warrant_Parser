/**
 * Bundled boundary lines for the offline report map (server side only).
 * Natural Earth land and country borders (world-atlas) and US Census state and
 * county lines (us-atlas). Both are public domain and ship inside the app, so the
 * map draws the same with or without a network connection.
 */
import { createRequire } from 'module';
import { feature, mesh } from 'topojson-client';
import type { StaticBasemap, StaticBasemapLayer, StaticMapPoint } from './staticMap';
import { validPoint } from './staticMap';

const req = createRequire(typeof __filename !== 'undefined' ? __filename : process.cwd() + '/index.js');
const cache = new Map<string, any>();

function topology(name: string): any | null {
  if (cache.has(name)) return cache.get(name);
  let topo: any = null;
  try {
    topo = req(name);
  } catch {
    topo = null;
  }
  cache.set(name, topo);
  return topo;
}

type Ring = Array<[number, number]>;

function ringsOf(geometry: any): Ring[] {
  if (!geometry) return [];
  if (geometry.type === 'FeatureCollection') return geometry.features.flatMap((f: any) => ringsOf(f.geometry));
  if (geometry.type === 'Feature') return ringsOf(geometry.geometry);
  if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString') return geometry.coordinates as Ring[];
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates as Ring[][]).flat();
  if (geometry.type === 'LineString') return [geometry.coordinates as Ring];
  return [];
}

function layer(kind: StaticBasemapLayer['kind'], mode: StaticBasemapLayer['mode'], file: string, object: string): StaticBasemapLayer | null {
  const topo = topology(file);
  const obj = topo?.objects?.[object];
  if (!obj) return null;
  const geo = mode === 'fill' ? feature(topo, obj) : mesh(topo, obj, (a: unknown, b: unknown) => a !== b);
  const rings = ringsOf(geo);
  return rings.length ? { kind, mode, rings } : null;
}

const US_BOX = { minLat: 17, maxLat: 72, minLng: -180, maxLng: -64 };

/** Pick a detail level for the area the points cover. Returns null if the data is not packaged. */
export function basemapFor(points: StaticMapPoint[]): StaticBasemap | null {
  let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180, n = 0;
  for (const p of points) {
    if (!validPoint(p.lat, p.lng)) continue;
    n += 1;
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);
  }
  if (!n) return null;
  const span = Math.max(maxLat - minLat, maxLng - minLng);
  const touchesUs = maxLat >= US_BOX.minLat && minLat <= US_BOX.maxLat && maxLng >= US_BOX.minLng && minLng <= US_BOX.maxLng;
  const layers: Array<StaticBasemapLayer | null> = [];
  if (span > 25) {
    layers.push(layer('land', 'fill', 'world-atlas/land-110m.json', 'land'));
    layers.push(layer('country', 'line', 'world-atlas/countries-110m.json', 'countries'));
    if (touchesUs) layers.push(layer('state', 'line', 'us-atlas/states-10m.json', 'states'));
  } else if (span > 2.5) {
    layers.push(layer('land', 'fill', 'world-atlas/land-50m.json', 'land'));
    if (touchesUs) layers.push(layer('state', 'line', 'us-atlas/states-10m.json', 'states'));
    layers.push(layer('country', 'line', 'world-atlas/countries-50m.json', 'countries'));
  } else {
    layers.push(layer('land', 'fill', 'world-atlas/land-50m.json', 'land'));
    if (touchesUs) {
      layers.push(layer('county', 'line', 'us-atlas/counties-10m.json', 'counties'));
      layers.push(layer('state', 'line', 'us-atlas/states-10m.json', 'states'));
    }
    layers.push(layer('country', 'line', 'world-atlas/countries-50m.json', 'countries'));
  }
  const kept = layers.filter((item): item is StaticBasemapLayer => !!item);
  if (!kept.length) return null;
  return {
    layers: kept,
    attribution: `Offline map: Natural Earth${touchesUs ? ' and US Census' : ''} boundaries (public domain).`,
  };
}
