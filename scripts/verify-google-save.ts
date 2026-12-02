/**
 * Saving a Google return whose export entries have no extension
 * (account.id.Product.Category_001 folders, a _001.001 folder, and a zip saved
 * without ".zip"), plus a file list too large for one request.
 * Runs the real server on a random port with a temporary database.
 * Synthetic names only (example.test, documentation ranges). No case data.
 * Run: npx tsx scripts/verify-google-save.ts
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import { spawn } from 'child_process';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const archiver = require('archiver');

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

const ACCOUNT = 'synthetic.user@example.test.100000001001';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uwrp-google-save-'));
const ret = path.join(root, 'SYNTH-RETURN-1');
const folder = (product: string, category: string, part = '001') => path.join(ret, `${ACCOUNT}.${product}.${category}_${part}`);
function write(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}

// Extracted category folders, named exactly like Google names its zips.
write(path.join(folder('GooglePay', 'Transactions'), 'Transactions.csv'), 'Time,Amount\n2026-09-01T10:00:00Z,1.00\n');
write(path.join(folder('Drive', 'DriveFiles'), 'Drive', 'notes.txt'), 'synthetic drive file');
write(path.join(folder('AccessLogActivity', 'Activity'), 'Activity.csv'), 'Activity Timestamp,IP Address\n2026-09-01 10:00:00 UTC,203.0.113.5\n');
write(path.join(ret, `${ACCOUNT}.AndroidDeviceConfigurationService.DeviceAndUserProfile_001.001`, 'Device.txt'), 'synthetic device profile');
// Large mailbox, sparse so it costs no disk space.
const mbox = path.join(folder('Mail', 'Mail'), 'Mail', 'All mail Including Spam and Trash.mbox');
fs.mkdirSync(path.dirname(mbox), { recursive: true });
{
  const fd = fs.openSync(mbox, 'w');
  fs.writeSync(fd, Buffer.from('From synthetic@example.test Thu Jan  1 00:00:00 2026\n'));
  fs.ftruncateSync(fd, Math.floor(2.6 * 1024 * 1024 * 1024));
  fs.closeSync(fd);
}
// A zip saved without ".zip".
const extensionlessZip = path.join(ret, `${ACCOUNT}.Contacts.Contacts_001`);
await new Promise<void>((resolve, reject) => {
  const out = fs.createWriteStream(extensionlessZip);
  const zip = archiver('zip');
  out.on('close', () => resolve());
  zip.on('error', reject);
  zip.pipe(out);
  zip.append('BEGIN:VCARD\nFN:Synthetic Contact\nEMAIL:contact@example.test\nEND:VCARD\n', { name: 'Contacts/Contacts.vcf' });
  zip.finalize();
});
// A zip-based document that must stay a file.
write(path.join(ret, 'Report.docx'), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)]));

const port: number = await new Promise(resolve => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => {
    const p = (srv.address() as net.AddressInfo).port;
    srv.close(() => resolve(p));
  });
});
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const tsxCli = path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
const server = spawn(process.execPath, [tsxCli, 'server.ts'], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port), DATABASE_PATH: path.join(dataDir, 'database.sqlite'), NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
server.stdout.on('data', chunk => { serverOut += chunk; });
server.stderr.on('data', chunk => { serverOut += chunk; });
const base = `http://127.0.0.1:${port}`;
const stop = () => { try { server.kill('SIGTERM'); } catch { /* gone */ } };

try {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${base}/api/diagnostics`);
      if (res.ok) break;
    } catch { /* starting */ }
    if (i > 150) throw new Error(`server did not start:\n${serverOut}`);
    await new Promise(r => setTimeout(r, 200));
  }
  const post = async (url: string, body: unknown) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  // The window registers what was dropped: the return's top-level entries.
  const top = fs.readdirSync(ret).map(name => path.join(ret, name));
  assert((await post('/api/media/register', { paths: [...top, ret, path.join(ret, 'gone_001')] })).ok, 'register');

  // 1. Each dropped entry is identified before anything is hashed.
  const kindsRes = await post('/api/fs/kinds', { paths: top });
  assert(kindsRes.ok, 'fs kinds');
  const kinds = new Map<string, { kind: string; zip: boolean }>();
  for (const item of (await kindsRes.json()).kinds) kinds.set(item.path, item);
  assert(kinds.get(folder('GooglePay', 'Transactions'))?.kind === 'directory', '_001 folder is a directory');
  assert(kinds.get(path.join(ret, `${ACCOUNT}.AndroidDeviceConfigurationService.DeviceAndUserProfile_001.001`))?.kind === 'directory', '_001.001 folder is a directory');
  assert(kinds.get(extensionlessZip)?.kind === 'file' && kinds.get(extensionlessZip)?.zip === true, 'zip without .zip is detected');
  assert(kinds.get(path.join(ret, 'Report.docx'))?.zip === false, '.docx is not treated as a zip');

  // 2. The hash route never answers 404 for these names (beta.25 did, for every one of them).
  for (const target of [folder('GooglePay', 'Transactions'), folder('Drive', 'DriveFiles'), path.join(ret, 'gone_001'), path.join(root, 'never-registered_001')]) {
    const res = await fetch(`${base}/api/media/hash-file?path=${encodeURIComponent(target)}`);
    assert(res.status === 200, `hash-file returned ${res.status} for ${path.basename(target)}`);
    const body = await res.json();
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) assert(body.directory === true && body.skipped === true && body.missing === false, 'folder is skipped, not missing');
    else assert(body.missing === true, 'missing path is reported as missing');
  }
  const zipHash = await (await fetch(`${base}/api/media/hash-file?path=${encodeURIComponent(extensionlessZip)}`)).json();
  assert(/^[0-9a-f]{64}$/.test(zipHash.sha256 || ''), 'the extensionless zip itself is hashed');

  // 3. A dropped folder is listed file by file; the extensionless zip is expanded.
  const listed = await post('/api/folder/list', { path: ret });
  assert(listed.ok, `folder list ${listed.status}`);
  const entries: Array<{ path: string; rel: string; name: string; size: number }> = (await listed.json()).entries;
  const rels = entries.map(e => e.rel.replace(/\\/g, '/'));
  assert(rels.some(r => r.endsWith('GooglePay.Transactions_001/Transactions.csv')), 'file inside a _001 folder is listed');
  assert(rels.some(r => r.endsWith('DeviceAndUserProfile_001.001/Device.txt')), 'file inside a _001.001 folder is listed');
  assert(rels.some(r => r.endsWith('Contacts.Contacts_001/Contacts/Contacts.vcf')), 'extensionless zip is expanded');
  assert(entries.some(e => e.name.endsWith('.mbox') && e.size > 2 * 1024 * 1024 * 1024), 'large mailbox is listed with its size');
  for (const entry of entries.filter(e => e.size < 1024 * 1024)) {
    const res = await fetch(`${base}/api/media/hash-file?path=${encodeURIComponent(entry.path)}`);
    assert(res.status === 200, `hash of listed file ${entry.name} returned ${res.status}`);
    const body = await res.json();
    assert(/^[0-9a-f]{64}$/.test(body.sha256 || ''), `listed file ${entry.name} is hashed`);
  }

  // 4. Save: a file list far over the 64 MB request limit, sent in batches.
  const caseId = 'case-synthetic-google-save';
  const rows: Array<Record<string, unknown>> = entries.map(e => ({ name: e.name, relativePath: `SYNTH-RETURN-1/${e.rel}`, size: e.size, isMedia: false, sourcePath: e.path, provider: 'google', returnId: 'ret-1' }));
  const longDir = 'Mail/All mail Including Spam and Trash/' + 'nested-folder-'.repeat(60);
  for (let i = 0; rows.length < 60000; i++) {
    rows.push({ name: `${100000000000000000n + BigInt(i)}.json`, relativePath: `SYNTH-RETURN-1/${ACCOUNT}.Mail.Mail_001/${longDir}${i}.json`, size: 1024, isMedia: false, sourcePath: path.join(ret, `${ACCOUNT}.Mail.Mail_001`, `${i}.json`), provider: 'google', returnId: 'ret-1' });
  }
  const totalBytes = Buffer.byteLength(JSON.stringify(rows));
  assert(totalBytes > 64 * 1024 * 1024, `synthetic file list is ${totalBytes} bytes; it must exceed the 64 MB limit`);

  // beta.25 behaviour: one body. It must now fail with a JSON reason that is also logged.
  const single = await post('/api/cases', { id: caseId, case_id_code: 'SYNTH', files: rows });
  assert(single.status === 413, `one oversized save body returned ${single.status}`);
  const singleBody = await single.json().catch(() => null);
  assert(singleBody && typeof singleBody.error === 'string' && /limit/i.test(singleBody.error), 'oversized body answers with a JSON reason');
  const logText = fs.readFileSync(path.join(dataDir, 'uwrp-errors.log'), 'utf8');
  assert(/Request failed: POST \/api\/cases \(413\)/.test(logText), 'the server logs why the save request failed');
  assert(/HASH Skipped hashing/.test(logText), 'skipped folder hashes are noted in the log');

  // beta.26 behaviour: batches, then one small commit.
  const saveId = 'save-synthetic-1';
  let sent = 0;
  let batch: typeof rows = [];
  let bytes = 0;
  const flush = async () => {
    const res = await post(`/api/cases/${caseId}/files`, { saveId, offset: sent, reset: sent === 0, files: batch });
    assert(res.ok, `staging batch at ${sent} returned ${res.status}`);
    sent += batch.length;
    batch = [];
    bytes = 0;
  };
  for (const row of rows) {
    const approx = 400 + String(row.name).length + String(row.relativePath).length + String(row.sourcePath).length;
    if (batch.length && (bytes + approx > 4 * 1024 * 1024 || batch.length >= 5000)) await flush();
    batch.push(row);
    bytes += approx;
  }
  await flush();
  const commit = await post('/api/cases', { id: caseId, case_id_code: 'SYNTH', active_provider: 'google', filesSaveId: saveId, filesExpected: rows.length, returns: [{ id: 'ret-1', name: 'SYNTH-RETURN-1', provider: 'google', role: 'unassigned', fileCount: rows.length }], keepEvents: true });
  assert(commit.ok, `commit returned ${commit.status}: ${await commit.text()}`);
  const evRes = await post(`/api/cases/${caseId}/events`, { offset: 0, events: [{ id: 'e1', timestamp: '2026-09-01T10:00:00Z', category: 'connection', sender: 'synthetic', content: 'login', ipAddress: '203.0.113.5', sourceFile: 'Activity.csv' }], reset: true, complete: true });
  assert(evRes.ok, 'events stored');
  const loaded = await (await fetch(`${base}/api/cases/${caseId}`)).json();
  assert(Array.isArray(loaded.files) && loaded.files.length === rows.length, `saved case has ${loaded.files?.length} files, expected ${rows.length}`);

  // An incomplete batch set changes nothing.
  const partial = await post(`/api/cases/${caseId}/files`, { saveId: 'save-partial', offset: 0, reset: true, files: rows.slice(0, 10) });
  assert(partial.ok, 'partial staging');
  const bad = await post('/api/cases', { id: caseId, case_id_code: 'SYNTH', filesSaveId: 'save-partial', filesExpected: rows.length, keepEvents: true });
  assert(bad.status === 500 && /incomplete/i.test((await bad.json()).error || ''), 'incomplete file list is refused with a reason');
  const still = await (await fetch(`${base}/api/cases/${caseId}`)).json();
  assert(still.files.length === rows.length, 'a refused save leaves the saved file list alone');

  console.log(`google save checks passed (${rows.length} files, ${(totalBytes / 1048576).toFixed(1)} MB file list in batches)`);
} finally {
  stop();
  fs.rmSync(root, { recursive: true, force: true });
}
