/**
 * Browser check for the Locations map capture. Builds a page whose map uses Tailwind v4-style
 * oklch() colors (the colors that made html2canvas throw "Attempting to parse an unsupported
 * color function 'oklch'"), draws a Leaflet map with markers, runs captureMapElement() in headless
 * Chrome, and checks a non-blank PNG comes back. Skips when no Chrome/Chromium is installed.
 * Synthetic data only.
 * Run: npx tsx scripts/verify-map-capture-browser.ts [outDir]
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-capture-'));
fs.mkdirSync(outDir, { recursive: true });

const candidates = [
  process.env.CHROME_PATH || '',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);
const chrome = candidates.find(p => fs.existsSync(p));
if (!chrome) {
  console.log('map capture browser check skipped: no Chrome found (set CHROME_PATH)');
  process.exit(0);
}

const entry = path.join(outDir, 'capture-entry.ts');
fs.writeFileSync(entry, `
import L from 'leaflet';
import { captureMapElement } from ${JSON.stringify(path.join(root, 'src/lib/mapCapture.ts'))};
const el = document.getElementById('map')!;
const map = L.map(el, { zoomControl: true, attributionControl: true }).setView([39.1, -94.58], 11);
const pts: Array<[number, number, string]> = [[39.0997, -94.5786, '#d97706'], [39.12, -94.55, '#e11d48'], [39.06, -94.62, '#059669'], [39.15, -94.5, '#7c3aed']];
for (const [lat, lng, color] of pts) {
  L.marker([lat, lng], { icon: L.divIcon({ className: 'pin', html: '<span style="display:block;width:16px;height:16px;border-radius:50%;border:2px solid oklch(98.4% 0.003 247.858);background:' + color + '"></span>', iconSize: [16, 16] }) }).addTo(map);
}
L.polyline(pts.map(p => [p[0], p[1]] as [number, number]), { color: 'oklch(62.3% 0.214 259.815)', weight: 3 }).addTo(map);
setTimeout(async () => {
  const out = document.getElementById('out')!;
  try {
    const shot = await captureMapElement(el, '#0f172a');
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      const colors = new Set<number>();
      for (let i = 0; i < d.length; i += 64) colors.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | (d[i + 2] >> 4));
      out.setAttribute('data-result', 'ok');
      out.setAttribute('data-method', shot.method);
      out.setAttribute('data-size', img.width + 'x' + img.height);
      out.setAttribute('data-colors', String(colors.size));
      out.textContent = shot.dataUrl;
      document.getElementById('preview')!.setAttribute('src', shot.dataUrl);
    };
    img.src = shot.dataUrl;
  } catch (err) {
    out.setAttribute('data-result', 'error');
    out.textContent = String(err && (err as Error).message || err);
  }
}, 300);
`);
await build({ entryPoints: [entry], bundle: true, nodePaths: [path.join(root, 'node_modules')], format: 'iife', outfile: path.join(outDir, 'capture.js'), loader: { '.png': 'dataurl' }, logLevel: 'silent' });
const leafletCss = fs.readFileSync(path.join(root, 'node_modules/leaflet/dist/leaflet.css'), 'utf8');
fs.writeFileSync(path.join(outDir, 'capture.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${leafletCss}
:root{--color-slate-900:oklch(20.8% 0.042 265.755);--color-emerald-500:oklch(69.6% 0.17 162.48);--color-white:oklch(100% 0 0)}
body{margin:0;background:var(--color-slate-900);color:oklch(92.9% 0.013 255.508);font:13px system-ui}
#map{width:640px;height:400px;background:linear-gradient(135deg, oklch(37.2% 0.044 257.287), oklch(27.9% 0.041 260.031));border:2px solid var(--color-emerald-500);box-shadow:0 0 0 4px oklch(79.2% 0.209 151.711 / 0.4)}
.leaflet-container .leaflet-control-attribution{background:oklch(100% 0 0 / 0.8);color:oklch(44.6% 0.043 257.281)}
.pin{background:transparent;border:0}
#out{display:none}
#preview{display:block;margin-top:12px;border:1px dashed oklch(70.4% 0.04 256.788)}
</style></head><body><div id="map"></div><p>Captured PNG:</p><img id="preview" alt=""><pre id="out"></pre><script src="capture.js"></script></body></html>`);

// Drive Chrome over the DevTools protocol and wait for the page to report.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-chrome-'));
const url = 'file://' + path.join(outDir, 'capture.html');
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=700,900', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
try {
  let port = '';
  for (let i = 0; i < 100 && !port; i++) {
    const file = path.join(profile, 'DevToolsActivePort');
    if (fs.existsSync(file)) port = fs.readFileSync(file, 'utf8').split('\n')[0].trim();
    if (!port) await sleep(100);
  }
  if (!port) throw new Error('Chrome did not start');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
  const page = targets.find(t => t.type === 'page');
  if (!page) throw new Error('no Chrome page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map<number, (value: any) => void>();
  ws.onmessage = event => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); }
  };
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  let state: any = null;
  for (let i = 0; i < 300; i++) {
    await sleep(100);
    const r = await send('Runtime.evaluate', { expression: `(() => { const o = document.getElementById('out'); return o && o.getAttribute('data-result') ? { result: o.getAttribute('data-result'), method: o.getAttribute('data-method'), size: o.getAttribute('data-size'), colors: Number(o.getAttribute('data-colors') || 0), text: o.textContent } : null; })()`, returnByValue: true });
    state = r.result?.result?.value || null;
    if (state) break;
  }
  if (!state) throw new Error('map capture did not finish in Chrome');
  if (state.result !== 'ok') throw new Error(`map capture failed in Chrome: ${state.text}`);
  const [w, h] = String(state.size).split('x').map(Number);
  if (w < 600 || h < 380) throw new Error(`capture is the map size: ${state.size}`);
  if (state.colors < 8) throw new Error(`capture is not blank (${state.colors} colors)`);
  fs.writeFileSync(path.join(outDir, 'map-capture.png'), Buffer.from(String(state.text).split(',')[1], 'base64'));
  await sleep(300);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) fs.writeFileSync(path.join(outDir, 'capture-page.png'), Buffer.from(shot.result.data, 'base64'));
  ws.close();
  console.log(`map capture browser check passed (oklch page, ${state.method} capture, ${state.size} PNG, ${state.colors} colors) -> ${outDir}`);
} finally {
  proc.kill();
}
