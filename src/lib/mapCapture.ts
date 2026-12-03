/**
 * Picture of the Locations map.
 *
 * html2canvas 1.x re-implements CSS parsing and throws on modern color functions such as
 * oklch(), which Tailwind v4 uses for every palette color ("Attempting to parse an unsupported
 * color function 'oklch'"). Neither path here parses CSS colors:
 *  1. Desktop app: Electron's webContents.capturePage() copies the pixels Chromium already drew.
 *  2. Browser / fallback: html-to-image clones the node into an SVG foreignObject and lets the
 *     browser render it, so any color the browser understands works.
 */
import { toPng } from 'html-to-image';

export interface CaptureRect { x: number; y: number; width: number; height: number }
export interface MapCaptureResult { dataUrl: string; method: 'desktop' | 'dom'; width: number; height: number }

/** Clamp an element rectangle to the visible viewport; null when nothing is visible. */
export function clampCaptureRect(rect: CaptureRect, viewport: { width: number; height: number }): CaptureRect | null {
  const values = [rect.x, rect.y, rect.width, rect.height, viewport.width, viewport.height];
  if (values.some(v => !Number.isFinite(v))) return null;
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width));
  const bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height));
  const width = right - x;
  const height = bottom - y;
  if (width < 8 || height < 8) return null;
  return { x, y, width, height };
}

/** True for a non-trivial PNG data URL. */
export function isPngDataUrl(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]{64,}$/.test(value);
}

// 1x1 transparent PNG used when a map tile cannot be fetched (offline, or no CORS header).
const BLANK_TILE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function captureWithDesktop(el: HTMLElement): Promise<MapCaptureResult | null> {
  const api = typeof window !== 'undefined' ? window.forensicDesktop : undefined;
  if (!api?.captureRect) return null;
  el.scrollIntoView({ block: 'center', inline: 'nearest' });
  await wait(350);
  const box = el.getBoundingClientRect();
  const rect = clampCaptureRect(
    { x: box.left, y: box.top, width: box.width, height: box.height },
    { width: window.innerWidth, height: window.innerHeight }
  );
  if (!rect) return null;
  const dataUrl = await api.captureRect(rect);
  if (!isPngDataUrl(dataUrl)) return null;
  return { dataUrl, method: 'desktop', width: rect.width, height: rect.height };
}

async function captureWithDom(el: HTMLElement, backgroundColor: string): Promise<MapCaptureResult> {
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const dataUrl = await toPng(el, {
    backgroundColor,
    pixelRatio: Math.min(2, window.devicePixelRatio || 1),
    skipFonts: true,
    imagePlaceholder: BLANK_TILE,
    cacheBust: false,
  });
  if (!isPngDataUrl(dataUrl)) throw new Error('The map picture came back empty.');
  return { dataUrl, method: 'dom', width, height };
}

/** Capture the map element as a PNG data URL. Throws only when every method failed. */
export async function captureMapElement(el: HTMLElement, backgroundColor = '#0f172a'): Promise<MapCaptureResult> {
  let desktopError: unknown = null;
  try {
    const shot = await captureWithDesktop(el);
    if (shot) return shot;
  } catch (err) {
    desktopError = err;
  }
  try {
    return await captureWithDom(el, backgroundColor);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    const first = desktopError instanceof Error ? ` Desktop capture: ${desktopError.message}.` : '';
    throw new Error(`Could not capture the map: ${why}.${first}`);
  }
}
