import express from "express";
import { parseAppleFile } from "./src/lib/appleParsers";
import { listAppleReturn } from "./src/lib/appleListing";
import { parseAppleWorkbook } from "./src/lib/appleWorkbook";
import { ZIP_WORKSPACE_ID, extractZipToWorkspace } from "./src/lib/zipWorkspace";
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import Database from "better-sqlite3";
import {
  migrate,
  listCases,
  loadWorkspace,
  evidenceTagFromRow,
  loadTagDefinitions,
  loadEvents,
  saveWorkspace,
  stageFileRows,
  deleteWorkspace,
  getLastCaseId,
  rememberLastCase,
  registerMediaPaths,
  isAllowedMediaPath,
  appendEventRows,
  storeTextContent,
  readStoredTextPreview,
  readStoredMedia,
  cacheMediaFile,
  removeMediaCache,
  loadCaseLocations,
  countCaseLocations,
  copyCaseLocations,
  insertForensicHashes,
  listHashSets,
  createHashSet,
  addHashSetEntries,
  deleteHashSet,
  matchHashSets,
  hashInventory,
  hashAudit,
} from "./src/lib/caseDatabase";
import { hashBuffer, hashFileStream } from "./src/lib/streamHash";
import { readMediaLocation } from "./src/lib/mediaLocation";
import { findSidecarPath, readMediaLocationWithSidecar, readSidecarText } from "./src/lib/sidecarDisk";
import { parseGoogleSidecar } from "./src/lib/googleSidecar";
import { rescanCaseLocations } from "./src/lib/scanCaseLocations";
import { parseFileAtPath, readTextPreview } from "./src/lib/parseSourceFile";
import { cancelPortableExport, getPortableExport, startPortableExport } from "./src/lib/streamPortableCase";
import { startHtmlReportJob, startPdfReportJob, getReportJob } from "./src/lib/reportJobs";
import { cleanMapCapture, type AssembleReportArgs } from "./src/lib/caseReportHtml";
import type { ForensicEvent, ProviderType } from "./src/types";
import { extractFrames, newJob } from "./src/lib/ffmpegFrames";
import { folderSummary, isExtensionlessZip, pathKind } from "./src/lib/pathInspect";
import { inventoryFolderDetailed } from "./src/lib/zipWorkspace";
import { reportLocationsFromCase } from "./src/lib/reportLocations";

function appendErrorLog(logPath: string, level: string, message: string, detail?: string): void {
  try {
    const line = `[${new Date().toISOString()}] ${level} ${message}${detail ? `\n${detail}` : ""}\n`;
    fs.appendFileSync(logPath, line);
  } catch (err) {
    console.error("Failed to write error log:", err);
  }
}

function storedBytes(stored: string): Buffer {
  const dataUrl = stored.match(/^data:[^;]*;base64,([\s\S]+)$/);
  if (dataUrl) return Buffer.from(dataUrl[1], "base64");
  return Buffer.from(stored, "binary");
}

function resolveStaticDir(): string {
  const built = path.resolve(process.cwd(), "dist");
  try {
    if (typeof __dirname === "string" && __dirname && __dirname !== "." && fs.existsSync(path.join(__dirname, "index.html"))) {
      return __dirname;
    }
  } catch {
    /* ESM source has no __dirname */
  }
  if (fs.existsSync(path.join(built, "index.html"))) return built;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    if (fs.existsSync(path.join(here, "index.html"))) return here;
  } catch {
    /* CJS bundle leaves import.meta empty */
  }
  return built;
}

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;

  app.use(express.json({ limit: "64mb" }));
  app.use(express.urlencoded({ limit: "32mb", extended: true }));

  const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), "database.sqlite");
  const dataDir = path.dirname(dbPath);
  const logPath = path.join(dataDir, "uwrp-errors.log");
  const mediaCacheRoot = path.join(dataDir, "media-cache");
  fs.mkdirSync(dataDir, { recursive: true });

  const hashSkipNoted = new Set<string>();
  const noteHashSkip = (filePath: string, why: string) => {
    if (hashSkipNoted.has(filePath) || hashSkipNoted.size > 5000) return;
    hashSkipNoted.add(filePath);
    appendErrorLog(logPath, "HASH", `Skipped hashing ${path.basename(filePath)}`, why);
  };

  console.log(`[Backend] Initializing SQLite database at: ${dbPath}`);
  const db = new Database(dbPath);
  migrate(db);

  app.get("/api/diagnostics", (_req, res) => {
    res.json({
      logPath,
      logFileName: "uwrp-errors.log",
      databasePath: dbPath,
      logFolder: dataDir,
    });
  });

  app.post("/api/client-log", (req, res) => {
    const message = String(req.body?.message || "Client error");
    const detail = String(req.body?.detail || "");
    const source = String(req.body?.source || "renderer");
    appendErrorLog(logPath, source.toUpperCase(), message, detail);
    res.json({ success: true, logPath });
  });

  app.get("/api/session/last-case", (_req, res) => {
    try {
      res.json({ id: getLastCaseId(db) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/cases", (_req, res) => {
    try {
      res.json(listCases(db));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/cases/:id/events", (req, res) => {
    try {
      const offset = Math.max(0, parseInt(String(req.query.offset || "0"), 10) || 0);
      const limit = Math.min(2000, Math.max(1, parseInt(String(req.query.limit || "1000"), 10) || 1000));
      const events = loadEvents(db, req.params.id, offset, limit);
      res.json({ offset, limit, events });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/cases/:id/events", (req, res) => {
    try {
      const events = Array.isArray(req.body?.events) ? (req.body.events as ForensicEvent[]) : [];
      const offset = Math.max(0, parseInt(String(req.body?.offset || "0"), 10) || 0);
      const reset = !!req.body?.reset;
      const tx = db.transaction(() => {
        if (reset) db.prepare(`DELETE FROM case_events WHERE case_id = ?`).run(req.params.id);
        appendEventRows(db, req.params.id, events, offset);
        const count = (db.prepare(`SELECT COUNT(*) AS n FROM case_events WHERE case_id = ?`).get(req.params.id) as { n: number }).n;
        db.prepare(
          `INSERT INTO case_parse (case_id, signature, provider, accounts_json, account_changes_json, summary_json, account_info_json, event_count, complete)
           VALUES (?, '', '', '[]', '[]', 'null', 'null', ?, ?)
           ON CONFLICT(case_id) DO UPDATE SET event_count = excluded.event_count, complete = excluded.complete`
        ).run(req.params.id, count, req.body?.complete === false ? 0 : 1);
      });
      tx();
      res.json({ success: true, stored: events.length });
    } catch (err: any) {
      appendErrorLog(logPath, "SERVER", "Failed to store events", err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/cases/:id", (req, res) => {
    try {
      const workspace = loadWorkspace(db, req.params.id);
      if (!workspace) return res.status(404).json({ error: "Case not found" });
      res.json(workspace);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Files for a save arrive in batches; POST /api/cases with filesSaveId swaps them in.
  app.post("/api/cases/:id/files", (req, res) => {
    try {
      const saveId = String(req.body?.saveId || "");
      if (!saveId) return res.status(400).json({ error: "saveId is required" });
      const files = Array.isArray(req.body?.files) ? req.body.files : [];
      const offset = Math.max(0, parseInt(String(req.body?.offset || "0"), 10) || 0);
      const staged = stageFileRows(db, req.params.id, saveId, files, offset, !!req.body?.reset);
      res.json({ success: true, staged });
    } catch (err: any) {
      appendErrorLog(logPath, "SERVER", "Failed to stage case files for save", err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/cases", (req, res) => {
    try {
      if (!req.body?.id) return res.status(400).json({ error: "Case id is required" });
      saveWorkspace(db, {
        id: req.body.id,
        case_id_code: req.body.case_id_code,
        investigator_name: req.body.investigator_name,
        suspect_name: req.body.suspect_name,
        active_provider: req.body.active_provider,
        signature: req.body.signature,
        locationRev: Number(req.body.locationRev || 0),
        files: req.body.files,
        filesSaveId: req.body.filesSaveId ? String(req.body.filesSaveId) : undefined,
        filesExpected: req.body.filesExpected != null ? Number(req.body.filesExpected) : undefined,
        events: Array.isArray(req.body.events) ? req.body.events : undefined,
        accounts: req.body.accounts,
        accountChanges: req.body.accountChanges,
        summaryStats: req.body.summaryStats,
        accountInfo: req.body.accountInfo,
        evidence_tags: req.body.evidence_tags,
        tag_definitions: Array.isArray(req.body.tag_definitions) ? req.body.tag_definitions : undefined,
        keepEvents: req.body.keepEvents === true || !Array.isArray(req.body.events),
      });
      res.json({ success: true, id: req.body.id });
    } catch (err: any) {
      appendErrorLog(logPath, "SERVER", "Failed to save case", err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/cases/:id", (req, res) => {
    try {
      deleteWorkspace(db, req.params.id);
      removeMediaCache(mediaCacheRoot, req.params.id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/media/register", (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.map((p: unknown) => String(p)) : [];
      const count = registerMediaPaths(db, paths);
      res.json({ success: true, count });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // What each dropped path is: a file, a folder, or a zip without ".zip".
  app.post("/api/fs/kinds", (req, res) => {
    try {
      const paths = Array.isArray(req.body?.paths) ? req.body.paths.map((p: unknown) => String(p)).slice(0, 100000) : [];
      const kinds = paths.map((p: string) => {
        if (!isAllowedMediaPath(db, p)) return { path: p, kind: "missing", zip: false };
        const kind = pathKind(p);
        return { path: p, kind, zip: kind === "file" && isExtensionlessZip(p) };
      });
      res.json({ kinds });
    } catch (err: any) {
      appendErrorLog(logPath, "SERVER", "Failed to inspect dropped paths", err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // A dropped folder: every file under it (zips inside are expanded), registered for reading.
  app.post("/api/folder/list", async (req, res) => {
    try {
      const dir = String(req.body?.path || "");
      if (!dir || !isAllowedMediaPath(db, dir) || pathKind(dir) !== "directory") {
        return res.status(400).json({ error: "folder path not registered" });
      }
      const out = await inventoryFolderDetailed(dir, path.join(mediaCacheRoot, "_folders"));
      registerMediaPaths(db, out.entries.map((entry) => entry.path));
      for (let i = 0; i < out.failed.length && i < 200; i++) {
        appendErrorLog(logPath, "SKIP", out.failed[i].rel || path.basename(dir), out.failed[i].error);
      }
      res.json({
        entries: out.entries.map(({ path: filePath, rel, name, size, head }) => ({ path: filePath, rel, name, size, head })),
        failed: out.failed,
      });
    } catch (err: any) {
      appendErrorLog(logPath, "FOLDER", "Failed to list dropped folder", err.stack || err.message);
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.post("/api/apple/list", (req, res) => {
    try {
      const roots = req.body?.roots || {};
      const extracted = Array.isArray(roots.extracted) ? roots.extracted.map(String) : String(roots.extracted || "");
      const out = listAppleReturn(extracted, String(roots.derived || ""));
      registerMediaPaths(db, out.map((entry) => entry.path));
      res.json({ entries: out });
    } catch (err: any) {
      appendErrorLog(logPath, "APPLE", "Failed to list Apple return", err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/zip/workspace", async (req, res) => {
    try {
      const sourcePath = String(req.body?.sourcePath || "");
      if (!sourcePath || !isAllowedMediaPath(db, sourcePath) || !(/\.zip$/i.test(sourcePath) || isExtensionlessZip(sourcePath))) {
        return res.status(400).json({ error: "zip path not registered" });
      }
      const out = await extractZipToWorkspace(sourcePath, mediaCacheRoot);
      registerMediaPaths(db, out.entries.map((entry) => entry.path));
      for (let i = 0; i < out.failed.length; i++) {
        appendErrorLog(logPath, "SKIP", out.failed[i].rel || path.basename(sourcePath), out.failed[i].error);
      }
      res.json({
        entries: out.entries.map(({ path: filePath, rel, name, size, head }) => ({ path: filePath, rel, name, size, head })),
        failed: out.failed,
        reused: out.reused,
      });
    } catch (err: any) {
      appendErrorLog(logPath, "ZIP", `Failed to extract zip (${ZIP_WORKSPACE_ID})`, err.stack || err.message);
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.post("/api/parse/source", async (req, res) => {
    try {
      const sourcePath = String(req.body?.sourcePath || "");
      const name = String(req.body?.name || path.basename(sourcePath));
      const provider = String(req.body?.provider || "discord") as ProviderType;
      const relativePath = req.body?.relativePath ? String(req.body.relativePath) : undefined;
      if (!sourcePath || !isAllowedMediaPath(db, sourcePath)) {
        return res.status(403).json({ error: "Path is not registered for this case" });
      }
      if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
        return res.status(404).json({ error: "Source file is missing", missing: true });
      }
      if (provider === "apple" && /\.xlsx$/i.test(name)) {
        return res.json(await parseAppleWorkbook(name, sourcePath, relativePath));
      }
      let parsed;
      if (provider === "apple" && req.body?.noData) {
        const st = fs.statSync(sourcePath);
        const appleText = st.size > 2 * 1024 * 1024 ? "" : fs.readFileSync(sourcePath, "utf8");
        parsed = parseAppleFile(name, appleText, relativePath, { noData: true });
      } else {
        parsed = await parseFileAtPath(provider, name, sourcePath, relativePath);
      }
      const warnings = Array.isArray((parsed as { warnings?: Array<{ relativePath?: string; error?: string }> }).warnings)
        ? (parsed as { warnings: Array<{ relativePath?: string; error?: string }> }).warnings
        : [];
      for (let i = 0; i < warnings.length; i++) {
        const rel = String(warnings[i]?.relativePath || relativePath || name);
        appendErrorLog(logPath, "SKIP", rel, warnings[i]?.error || "skipped");
      }
      res.json(parsed);
    } catch (err: any) {
      const rel = String(req.body?.relativePath || req.body?.name || "file");
      appendErrorLog(logPath, "SKIP", rel, err.stack || err.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/text-preview", (req, res) => {
    try {
      const sourcePath = String(req.query.path || "");
      if (!sourcePath || !isAllowedMediaPath(db, sourcePath)) {
        return res.status(403).json({ error: "Path is not registered for this case, so the file cannot be read." });
      }
      if (!fs.existsSync(sourcePath)) return res.status(404).json({ error: "File is not on disk.", missing: true });
      const maxRaw = Number(req.query.max);
      const max = Number.isFinite(maxRaw) ? Math.min(Math.max(Math.floor(maxRaw), 1), 2_000_000) : 1_500_000;
      const preview = readTextPreview(sourcePath, max);
      res.json({ text: preview.text, truncated: preview.truncated });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not read the file." });
    }
  });

  app.get("/api/cases/:id/file-text", (req, res) => {
    try {
      const rel = String(req.query.rel || "");
      const name = String(req.query.name || "");
      const maxRaw = Number(req.query.max);
      const max = Number.isFinite(maxRaw) ? Math.min(Math.max(Math.floor(maxRaw), 1), 2_000_000) : 1_500_000;
      const preview = readStoredTextPreview(db, req.params.id, rel, name, max);
      if (preview == null) return res.status(404).json({ error: "No stored text for this file. It was not kept in the case database." });
      res.json({ text: preview, truncated: preview.length >= max });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not read stored text." });
    }
  });

  app.post(
    "/api/cases/:id/file-text",
    express.text({ limit: "256mb", type: "*/*" }),
    (req, res) => {
      try {
        const name = decodeURIComponent(String(req.header("x-filename") || "pasted.txt"));
        const relativePath = decodeURIComponent(String(req.header("x-relative-path") || name));
        const provider = req.header("x-provider") ? decodeURIComponent(String(req.header("x-provider"))) : null;
        const content = typeof req.body === "string" ? req.body : "";
        storeTextContent(db, req.params.id, relativePath, name, content, content.length, provider);
        res.json({ success: true });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.post(
    "/api/cases/:id/cache-media",
    express.raw({ limit: "512mb", type: "*/*" }),
    (req, res) => {
      try {
        const name = decodeURIComponent(String(req.header("x-filename") || "media.bin"));
        const relativePath = decodeURIComponent(String(req.header("x-relative-path") || name));
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
        const sourcePath = cacheMediaFile(mediaCacheRoot, req.params.id, relativePath, bytes);
        registerMediaPaths(db, [sourcePath]);
        res.json({ success: true, sourcePath, size: bytes.length });
      } catch (err: any) {
        appendErrorLog(logPath, "SERVER", "Failed to cache media", err.stack || err.message);
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.get("/api/local-media", (req, res) => {
    try {
      const filePath = String(req.query.path || "");
      if (!filePath || !isAllowedMediaPath(db, filePath)) {
        return res.status(404).json({ missing: true, error: "Media is not available" });
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return res.status(404).json({ missing: true, error: "Media file missing" });
      }
      res.setHeader("Cache-Control", "no-store");
      const resolved = path.resolve(filePath);
      const head = Buffer.alloc(80);
      const fd = fs.openSync(resolved, "r");
      let read = 0;
      try {
        read = fs.readSync(fd, head, 0, head.length, 0);
      } finally {
        fs.closeSync(fd);
      }
      const sniff = head.subarray(0, read).toString("utf8").trimStart().toLowerCase();
      if ((sniff.startsWith("<svg") || sniff.startsWith("<?xml")) && fs.statSync(resolved).size <= 2 * 1024 * 1024) {
        res.setHeader("Content-Type", "image/svg+xml");
        res.send(fs.readFileSync(resolved));
        return;
      }
      res.sendFile(resolved);
    } catch (err: any) {
      res.status(404).json({ missing: true, error: err.message });
    }
  });

  app.get("/api/cases/:id/stored-media", (req, res) => {
    try {
      const rel = String(req.query.rel || "");
      const name = String(req.query.name || "");
      const stored = readStoredMedia(db, req.params.id, rel, name);
      if (!stored) return res.status(404).json({ missing: true });
      res.setHeader("Cache-Control", "no-store");
      const dataUrl = stored.match(/^data:([^;]+);base64,([\s\S]+)$/);
      if (dataUrl) {
        res.setHeader("Content-Type", dataUrl[1]);
        res.send(Buffer.from(dataUrl[2], "base64"));
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.send(Buffer.from(stored));
    } catch (err: any) {
      res.status(404).json({ missing: true, error: err.message });
    }
  });

  // ffmpeg fallback preview frames (memory only; JPEGs returned in JSON, nothing written to disk)
  app.get("/api/media/frames", async (req, res) => {
    const job = newJob();
    res.on("close", () => { if (!res.writableEnded) job.kill(); });
    try {
      const src = String(req.query.src || "");
      const count = Number(req.query.count || 10);
      const u = new URL(src, "http://local");
      let input: { path?: string; bytes?: Buffer } | null = null;
      if (u.pathname === "/api/local-media") {
        const filePath = String(u.searchParams.get("path") || "");
        if (filePath && isAllowedMediaPath(db, filePath) && fs.existsSync(filePath)) input = { path: path.resolve(filePath) };
      } else {
        const m = u.pathname.match(/^\/api\/cases\/([^/]+)\/stored-media$/);
        if (m) {
          const stored = readStoredMedia(db, decodeURIComponent(m[1]), String(u.searchParams.get("rel") || ""), String(u.searchParams.get("name") || ""));
          if (stored) {
            const d = stored.match(/^data:([^;]+);base64,([\s\S]+)$/);
            input = { bytes: d ? Buffer.from(d[2], "base64") : Buffer.from(stored) };
          }
        }
      }
      if (!input) return res.status(404).json({ error: "Media is not available" });
      const out = await extractFrames(job, input, count);
      res.setHeader("Cache-Control", "no-store");
      res.json({ duration: out.duration, frames: out.frames.map(f => f.toString("base64")) });
    } catch (err: any) {
      if (!res.headersSent && !job.killed) res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/media/hash", express.raw({ type: "*/*", limit: "8gb" }), (req, res) => {
    try {
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!bytes.length) return res.status(400).json({ error: "Empty file" });
      const digests = hashBuffer(bytes);
      res.json({ ...digests, missing: false, size: bytes.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/media/hash-file", async (req, res) => {
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on("close", onClose);
    try {
      const caseId = String(req.query.caseId || "");
      const rel = String(req.query.rel || "");
      const storedName = String(req.query.name || "");
      if (caseId && storedName) {
        const stored = readStoredMedia(db, caseId, rel, storedName);
        if (!stored) return res.status(404).json({ missing: true });
        const bytes = storedBytes(stored);
        const digests = hashBuffer(bytes);
        return res.json({ ...digests, missing: false, size: bytes.length });
      }
      const filePath = String(req.query.path || "");
      if (!filePath || !isAllowedMediaPath(db, filePath)) {
        return res.json({ missing: true, reason: "not-registered" });
      }
      const kind = pathKind(filePath);
      if (kind === "directory") {
        // A Google export folder such as account.id.Product.Category_001. The files
        // inside are listed and hashed one by one; the folder itself has no digest.
        const summary = folderSummary(filePath, 5000);
        noteHashSkip(filePath, `Folder, not a file (${summary.files}${summary.truncated ? "+" : ""} files inside). Files inside are hashed individually.`);
        return res.json({ missing: false, skipped: true, directory: true, reason: "directory", files: summary.files });
      }
      if (kind !== "file") {
        noteHashSkip(filePath, kind === "missing" ? "Path no longer exists on disk." : "Not a regular file.");
        return res.json({ missing: true, reason: kind });
      }
      const digests = await hashFileStream(filePath, ac.signal);
      if (!res.writableEnded) res.json({ ...digests, missing: false, size: fs.statSync(filePath).size });
    } catch (err: any) {
      if (ac.signal.aborted || res.writableEnded) return;
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/media/exif", (req, res) => {
    try {
      const filePath = String(req.query.path || "");
      if (!filePath || !isAllowedMediaPath(db, filePath) || !fs.existsSync(filePath)) {
        return res.status(404).json({ missing: true });
      }
      const found = readMediaLocationWithSidecar(filePath);
      const gps = found && found.lat != null && found.lng != null ? { lat: found.lat, lng: found.lng } : null;
      res.json({
        gps,
        gpsAlt: found?.alt ?? null,
        capturedAt: found?.capturedAt ?? null,
        capturedSource: found?.capturedSource ?? null,
        device: found?.device ?? null,
        coordSource: found?.coordSource ?? null,
        missing: false,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Google sidecar for one media file: "<media name>.json" in the same folder (exact, case-insensitive).
  app.get("/api/media/sidecar", (req, res) => {
    try {
      const mediaPath = String(req.query.path || "");
      const hinted = String(req.query.json || "");
      let jsonPath = "";
      if (hinted && isAllowedMediaPath(db, hinted) && fs.existsSync(hinted)) {
        const expected = mediaPath ? `${path.basename(mediaPath)}.json`.toLowerCase() : "";
        if (!expected || path.basename(hinted).toLowerCase() === expected) jsonPath = hinted;
      }
      if (!jsonPath && mediaPath && isAllowedMediaPath(db, mediaPath)) jsonPath = findSidecarPath(mediaPath) || "";
      if (!jsonPath) return res.json({ found: false });
      const raw = readSidecarText(jsonPath);
      if (raw == null) return res.json({ found: true, name: path.basename(jsonPath), path: jsonPath, tooLarge: true });
      res.json({ found: true, name: path.basename(jsonPath), path: jsonPath, raw, info: parseGoogleSidecar(raw) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/hash-audit", (req, res) => {
    try {
      const hashes = Array.isArray(req.body?.hashes) ? req.body.hashes.map((value: unknown) => String(value || "")) : [];
      res.json(hashAudit(db, hashes));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/media/inspect", async (req, res) => {
    try {
      const caseId = String(req.query.caseId || "");
      const rel = String(req.query.rel || "");
      const storedName = String(req.query.name || "");
      if (caseId && storedName) {
        const stored = readStoredMedia(db, caseId, rel, storedName);
        if (!stored) return res.status(404).json({ missing: true });
        const bytes = storedBytes(stored);
        const digests = hashBuffer(bytes);
        return res.json({ ...digests, missing: false, size: bytes.length });
      }
      const filePath = String(req.query.path || "");
      if (!filePath || !isAllowedMediaPath(db, filePath)) {
        return res.status(404).json({ missing: true });
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return res.status(404).json({ missing: true });
      }
      const stat = fs.statSync(filePath);
      const digests = await hashFileStream(filePath);
      let found: ReturnType<typeof readMediaLocationWithSidecar> = null;
      try {
        found = readMediaLocationWithSidecar(filePath);
      } catch {
        found = null;
      }
      const gps = found && found.lat != null && found.lng != null ? { lat: found.lat, lng: found.lng } : null;
      res.json({
        md5: digests?.md5 || null,
        sha1: digests?.sha1 || null,
        sha256: digests?.sha256 || null,
        gps,
        gpsAlt: found?.alt ?? null,
        capturedAt: found?.capturedAt ?? null,
        capturedSource: found?.capturedSource ?? null,
        device: found?.device ?? null,
        coordSource: found?.coordSource ?? null,
        size: stat.size,
        missing: false,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Export a case as a downloadable SQLite file.
  app.get("/api/cases/:id/export", async (req, res) => {
    let tempDbPath = "";
    try {
      const { id } = req.params;
      const mediaOption = (req.query.mediaOption as string) || "all";
      const caseMeta = db.prepare("SELECT * FROM cases WHERE id = ?").get(id) as any;
      if (!caseMeta) return res.status(404).json({ error: "Case not found" });
      const files = db.prepare("SELECT * FROM case_files WHERE case_id = ?").all(id) as any[];
      const tags = db.prepare("SELECT * FROM evidence_tags WHERE case_id = ?").all(id) as any[];
      const events = db.prepare("SELECT * FROM case_events WHERE case_id = ? ORDER BY event_index").all(id) as any[];
      const parseRow = db.prepare("SELECT * FROM case_parse WHERE case_id = ?").get(id);

      const taggedEventIds = new Set(tags.filter((t) => t.tagged === 1).map((t) => t.event_id as string));
      const safeCaseCode = (caseMeta.case_id_code || id).replace(/[^a-zA-Z0-9-_]/g, "_");
      tempDbPath = path.join(os.tmpdir(), `case_${safeCaseCode}_${Date.now()}.sqlite`);
      const tempDb = new Database(tempDbPath);
      migrate(tempDb);
      saveWorkspace(tempDb, {
        id: caseMeta.id,
        case_id_code: caseMeta.case_id_code,
        investigator_name: caseMeta.investigator_name,
        suspect_name: caseMeta.suspect_name,
        active_provider: caseMeta.active_provider,
        signature: caseMeta.parse_signature || (parseRow as any)?.signature || "",
        files: files
          .filter((f) => {
            if (f.is_media !== 1) return true;
            if (mediaOption === "none") return false;
            if (mediaOption === "tagged") {
              const fileKey = f.relative_path || f.name;
              return taggedEventIds.has(fileKey) || taggedEventIds.has(f.name);
            }
            return true;
          })
          .map((f) => ({
            name: f.name,
            relativePath: f.relative_path,
            size: f.size,
            isMedia: f.is_media === 1,
            mediaType: f.media_type,
            provider: f.provider,
            sourcePath: f.source_path,
            content: f.is_media === 1 ? "" : f.content,
            md5: f.md5,
            isScreenshot: f.is_screenshot === 1,
            skinTonePercent: f.skin_tone_percent,
            gps: f.gps_lat != null && f.gps_lng != null ? { lat: f.gps_lat, lng: f.gps_lng } : null,
            gpsAlt: f.gps_alt ?? null,
            capturedAt: f.captured_at || null,
            device: f.device || null,
            coordSource: f.coord_source || null,
            capturedSource: f.captured_source || null,
            forensicsProcessed: f.forensics_processed === 1,
          })),
        events: events.map((e) => JSON.parse(e.event_json)),
        accounts: parseRow ? JSON.parse((parseRow as any).accounts_json || "[]") : [],
        accountChanges: parseRow ? JSON.parse((parseRow as any).account_changes_json || "[]") : [],
        summaryStats: parseRow ? JSON.parse((parseRow as any).summary_json || "null") : null,
        accountInfo: parseRow ? JSON.parse((parseRow as any).account_info_json || "null") : null,
        evidence_tags: Object.fromEntries(tags.map((t) => [t.event_id, evidenceTagFromRow(t)])),
        tag_definitions: loadTagDefinitions(db, id),
        locationRev: Number(caseMeta.location_rev || 0),
      });
      copyCaseLocations(db, tempDb, id);
      tempDb.close();

      const optionSuffix = mediaOption === "tagged" ? "_tagged-media" : mediaOption === "none" ? "_no-media" : "";
      res.download(tempDbPath, `${safeCaseCode}${optionSuffix}_forensics.sqlite`, () => {
        if (tempDbPath && fs.existsSync(tempDbPath)) fs.unlinkSync(tempDbPath);
      });
    } catch (err: any) {
      if (tempDbPath && fs.existsSync(tempDbPath)) {
        try { fs.unlinkSync(tempDbPath); } catch { /* ignore */ }
      }
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/cases/import", express.raw({ limit: "2gb", type: "*/*" }), async (req, res) => {
    let tempImportPath = "";
    try {
      const buffer = req.body;
      if (!buffer || buffer.length === 0) return res.status(400).json({ error: "Empty database file received" });
      tempImportPath = path.join(os.tmpdir(), `import_${Date.now()}.sqlite`);
      fs.writeFileSync(tempImportPath, buffer);
      let importDb: Database.Database;
      try {
        importDb = new Database(tempImportPath, { readonly: true });
      } catch {
        if (fs.existsSync(tempImportPath)) fs.unlinkSync(tempImportPath);
        return res.status(400).json({ error: "Invalid SQLite database file" });
      }
      let importedIds: string[] = [];
      try {
        const cases = importDb.prepare(`SELECT * FROM cases`).all() as any[];
        importedIds = cases.map((c) => c.id);
        const merge = db.transaction(() => {
          for (const id of importedIds) {
            const loaded = loadWorkspace(importDb, id);
            if (!loaded) continue;
            const events = loadEvents(importDb, id, 0, 1_000_000);
            const fileRows = importDb.prepare(`SELECT * FROM case_files WHERE case_id = ?`).all(id) as any[];
            saveWorkspace(db, {
              id,
              case_id_code: loaded.case_id_code,
              investigator_name: loaded.investigator_name,
              suspect_name: loaded.suspect_name,
              active_provider: loaded.active_provider,
              signature: loaded.signature,
              accounts: loaded.accounts,
              accountChanges: loaded.accountChanges,
              summaryStats: loaded.summaryStats || undefined,
              accountInfo: loaded.accountInfo || undefined,
              evidence_tags: loaded.evidence_tags,
              tag_definitions: loaded.tag_definitions,
              events,
              files: fileRows.map((f) => ({
                name: f.name,
                relativePath: f.relative_path,
                size: f.size,
                isMedia: f.is_media === 1,
                mediaType: f.media_type,
                provider: f.provider,
                sourcePath: f.source_path,
                content: f.is_media === 1 ? "" : f.content,
                md5: f.md5,
                sha1: f.sha1,
                sha256: f.sha256,
                isScreenshot: f.is_screenshot === 1,
                skinTonePercent: f.skin_tone_percent,
                gps: f.gps_lat != null && f.gps_lng != null ? { lat: f.gps_lat, lng: f.gps_lng } : null,
                gpsAlt: f.gps_alt ?? null,
                capturedAt: f.captured_at || null,
                device: f.device || null,
                coordSource: f.coord_source || null,
                capturedSource: f.captured_source || null,
                forensicsProcessed: f.forensics_processed === 1,
              })),
              locationRev: Number(loaded.location_rev || 0),
            });
            copyCaseLocations(importDb, db, id);
          }
        });
        merge();
      } catch (dbErr: any) {
        importDb.close();
        if (fs.existsSync(tempImportPath)) fs.unlinkSync(tempImportPath);
        return res.status(400).json({ error: dbErr.message || "Invalid SQLite database or schema mismatch" });
      }
      importDb.close();
      if (fs.existsSync(tempImportPath)) fs.unlinkSync(tempImportPath);
      res.json({ success: true, imported_ids: importedIds });
    } catch (err: any) {
      if (tempImportPath && fs.existsSync(tempImportPath)) {
        try { fs.unlinkSync(tempImportPath); } catch { /* ignore */ }
      }
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/forensic-hashes", (_req, res) => {
    try {
      const rows = db.prepare("SELECT md5 FROM forensic_hashes").all() as Array<{ md5: string }>;
      res.json(rows.map((r) => r.md5));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/forensic-hashes", (req, res) => {
    try {
      const { hashes } = req.body;
      if (!Array.isArray(hashes)) return res.status(400).json({ error: "Invalid hashes array" });
      const saved = insertForensicHashes(db, hashes.map((item: unknown) => String(item)));
      res.json({ success: true, count: hashes.length, added: saved.added, alreadyPresent: saved.alreadyPresent });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/cases/:id/locations", (req, res) => {
    try {
      const offset = Math.max(0, parseInt(String(req.query.offset || "0"), 10) || 0);
      const limit = Math.min(5000, Math.max(1, parseInt(String(req.query.limit || "2000"), 10) || 2000));
      res.json({
        total: countCaseLocations(db, req.params.id),
        offset,
        locations: loadCaseLocations(db, req.params.id, offset, limit),
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/cases/:id/rescan-locations", (req, res) => {
    try {
      const files = Array.isArray(req.body?.files) ? req.body.files : undefined;
      const seeds = Array.isArray(req.body?.seeds) ? req.body.seeds : undefined;
      const result = rescanCaseLocations(db, req.params.id, { files, seeds });
      res.json(result);
    } catch (err: any) {
      appendErrorLog(logPath, "SERVER", "Location rescan failed", err?.stack || err?.message);
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/portable-case", (req, res) => {
    try {
      const destPath = String(req.body?.destPath || "");
      if (!destPath) return res.status(400).json({ error: "Choose where to save the portable case." });
      const id = startPortableExport({
        db,
        viewerDir: path.join(resolveStaticDir(), "portable"),
        logError: (message, detail) => appendErrorLog(logPath, "PORTABLE", message, detail),
        request: {
          caseDbId: String(req.body?.caseDbId || ""),
          destPath,
          caseId: String(req.body?.caseId || ""),
          investigatorName: String(req.body?.investigatorName || ""),
          suspectName: String(req.body?.suspectName || ""),
          provider: String(req.body?.provider || ""),
          providerName: String(req.body?.providerName || ""),
          briefingText: String(req.body?.briefingText || ""),
          includeMetadata: req.body?.includeMetadata !== false,
          includeBriefing: req.body?.includeBriefing !== false,
          includeEvidenceTags: req.body?.includeEvidenceTags !== false,
          onlyTaggedExhibits: !!req.body?.onlyTaggedExhibits,
          includeAccountInfo: req.body?.includeAccountInfo !== false,
          includeMessages: req.body?.includeMessages !== false,
          includeIpAudit: req.body?.includeIpAudit !== false,
          includeGeoMap: req.body?.includeGeoMap !== false,
          includeFiles: req.body?.includeFiles !== false,
          includeAccountChanges: req.body?.includeAccountChanges !== false,
          redactIpAddresses: !!req.body?.redactIpAddresses,
          redactPii: !!req.body?.redactPii,
          passcode: String(req.body?.passcode || ""),
          evidenceTags: req.body?.evidenceTags && typeof req.body.evidenceTags === "object" ? req.body.evidenceTags : undefined,
        },
      });
      res.json({ id });
    } catch (err: any) {
      appendErrorLog(logPath, "PORTABLE", err?.message || "Could not start portable export", err?.stack || "");
      res.status(500).json({ error: err?.message || "Could not start portable export" });
    }
  });

  app.get("/api/portable-case/:id", (req, res) => {
    const job = getPortableExport(String(req.params.id));
    if (!job) return res.status(404).json({ error: "That export is no longer running." });
    res.json(job);
  });

  app.post("/api/portable-case/:id/cancel", (req, res) => {
    cancelPortableExport(String(req.params.id));
    const job = getPortableExport(String(req.params.id));
    res.json(job || { cancelled: true });
  });

  const savedLocations = (
    caseDbId: string,
    files: Array<{ name: string; relativePath?: string; sourcePath?: string | null; isMedia?: boolean; mediaType?: string | null; gps?: { lat: number; lng: number } | null; capturedAt?: string | null; coordSource?: string | null }>,
    events: ForensicEvent[],
    tags: Record<string, { tagged?: boolean }>
  ) => {
    const stored = [];
    for (let offset = 0; offset < 500000; offset += 5000) {
      const batch = loadCaseLocations(db, caseDbId, offset, 5000);
      stored.push(...batch);
      if (batch.length < 5000) break;
    }
    return reportLocationsFromCase(files, stored, events, tags || {});
  };

  const reportFromSavedCase = (caseDbId: string, body: Record<string, unknown>): AssembleReportArgs => {
    const workspace = loadWorkspace(db, caseDbId);
    if (!workspace) throw new Error("Save the case before exporting. The report is built outside the window from the saved case.");
    const events: ForensicEvent[] = [];
    for (let offset = 0; ; offset += 2000) {
      const batch = loadEvents(db, caseDbId, offset, 2000);
      events.push(...batch);
      if (batch.length < 2000) break;
    }
    const files = (workspace.files || []).map(file => ({
      name: String(file.name || ""),
      relativePath: String(file.relativePath || ""),
      isMedia: !!file.isMedia,
      mediaType: (file.mediaType as string) || null,
      size: Number(file.size || 0),
      content: "",
      md5: (file.md5 as string) || null,
      sha256: (file.sha256 as string) || null,
      capturedAt: (file.capturedAt as string) || null,
      gps: file.gps as { lat: number; lng: number } | null,
      provider: (file.provider as string) || null,
      returnId: (file.returnId as string) || null,
      sourcePath: String(file.sourcePath || ""),
      coordSource: (file.coordSource as string) || null,
      capturedSource: (file.capturedSource as string) || null,
    }));
    if (!events.length && !files.some(file => file.isMedia)) {
      throw new Error("This case has no saved records yet. Wait for the case to finish saving, then export again.");
    }
    const accounts = workspace.accounts?.length
      ? workspace.accounts
      : (workspace.accountInfo ? [workspace.accountInfo] : []);
    return {
      caseId: String(body.caseId || workspace.case_id_code || "CASE"),
      agency: String(body.agency || ""),
      itemNumber: String(body.itemNumber || ""),
      examiner: String(body.examiner || workspace.investigator_name || ""),
      subject: String(body.subject || workspace.suspect_name || ""),
      providerName: String(body.providerName || workspace.active_provider || ""),
      notes: String(body.notes || ""),
      logoDataUrl: "",
      generatedAtIso: new Date().toISOString(),
      appVersion: String(body.appVersion || ""),
      exhibitsOnly: !!body.exhibitsOnly,
      blurImages: !!body.blurImages,
      timeZone: String(body.timeZone || "UTC"),
      redactIpAddresses: !!body.redactIpAddresses,
      redactPii: !!body.redactPii,
      includeAccount: body.includeAccount !== false,
      includeMessages: body.includeMessages !== false,
      includeTimeline: body.includeTimeline !== false,
      includeMedia: body.includeMedia !== false,
      includeEntities: body.includeEntities !== false,
      includeLocations: body.includeLocations !== false,
      includeSources: body.includeSources !== false,
      includeCaseIdentifiers: body.includeCaseIdentifiers !== false,
      embedMedia: !!body.embedMedia,
      events,
      files,
      tags: body.evidenceTags && typeof body.evidenceTags === "object" ? body.evidenceTags as AssembleReportArgs["tags"] : workspace.evidence_tags,
      tagDefinitions: Array.isArray(body.tagDefinitions) ? body.tagDefinitions as AssembleReportArgs["tagDefinitions"] : workspace.tag_definitions,
      accounts: accounts || [],
      locations: Array.isArray(body.locations) && body.locations.length
        ? body.locations as AssembleReportArgs["locations"]
        : savedLocations(caseDbId, files, events, (body.evidenceTags && typeof body.evidenceTags === "object" ? body.evidenceTags : workspace.evidence_tags) as Record<string, { tagged?: boolean }>),
      entities: Array.isArray(body.entities) ? body.entities as AssembleReportArgs["entities"] : [],
      mapCapture: cleanMapCapture(body.mapCapture),
    };
  };

  app.post("/api/report/html", (req, res) => {
    try {
      const destDir = String(req.body?.destDir || "");
      const caseDbId = String(req.body?.caseDbId || "");
      if (!destDir) return res.status(400).json({ error: "Choose a folder for the HTML report." });
      if (!caseDbId) return res.status(400).json({ error: "Save the case before exporting the HTML report." });
      const report = reportFromSavedCase(caseDbId, req.body || {});
      const id = startHtmlReportJob(destDir, report, (message, detail) => appendErrorLog(logPath, "REPORT", message, detail));
      res.json({ id });
    } catch (err: any) {
      appendErrorLog(logPath, "REPORT", "Could not start the HTML report", err?.stack || err?.message || String(err));
      res.status(500).json({ error: err?.message || "Could not start the HTML report" });
    }
  });

  app.post("/api/report/pdf", (req, res) => {
    try {
      const destPath = String(req.body?.destPath || "");
      const caseDbId = String(req.body?.caseDbId || "");
      if (!destPath) return res.status(400).json({ error: "Choose where to save the PDF report." });
      if (!caseDbId) return res.status(400).json({ error: "Save the case before exporting the PDF report." });
      const report = reportFromSavedCase(caseDbId, req.body || {});
      const id = startPdfReportJob(destPath, report, (message, detail) => appendErrorLog(logPath, "REPORT", message, detail));
      res.json({ id });
    } catch (err: any) {
      appendErrorLog(logPath, "REPORT", "Could not start the PDF report", err?.stack || err?.message || String(err));
      res.status(500).json({ error: err?.message || "Could not start the PDF report" });
    }
  });

  app.get("/api/report/:id", (req, res) => {
    const job = getReportJob(String(req.params.id));
    if (!job) return res.status(404).json({ error: "That report is no longer running." });
    res.json(job);
  });

  app.get("/api/hash-inventory", (_req, res) => {
    try {
      res.json(hashInventory(db));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/hash-sets/match", (req, res) => {
    try {
      const hashes = Array.isArray(req.body?.hashes) ? req.body.hashes : null;
      if (!hashes) return res.status(400).json({ error: "Invalid hashes array" });
      if (hashes.length > 20000) return res.status(400).json({ error: "Send at most 20000 hashes at a time." });
      res.json(matchHashSets(db, hashes.map((item: unknown) => String(item))));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/hash-sets", (_req, res) => {
    try {
      res.json(listHashSets(db));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/hash-sets", (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      const category = String(req.body?.category || "custom");
      if (!name) return res.status(400).json({ error: "Name the hash set before importing." });
      if (!["csam", "notable", "ignorable", "custom"].includes(category)) {
        return res.status(400).json({ error: "Unknown hash set category." });
      }
      const id = createHashSet(db, name, category);
      res.json({ id });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/hash-sets/:id/hashes", (req, res) => {
    try {
      const hashes = Array.isArray(req.body?.hashes) ? req.body.hashes : null;
      if (!hashes) return res.status(400).json({ error: "Invalid hashes array" });
      const added = addHashSetEntries(db, req.params.id, hashes.map((item: unknown) => String(item)));
      res.json({ success: true, added });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/hash-sets/:id", (req, res) => {
    try {
      deleteHashSet(db, req.params.id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/forensic-hashes", (_req, res) => {
    try {
      db.prepare("DELETE FROM forensic_hashes").run();
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Request errors (a body over the size limit, broken JSON) used to fall through to
  // Express's HTML error page: the window only saw "Save failed" and nothing was logged.
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err) return next();
    const status = Number(err.status || err.statusCode || 500);
    const tooLarge = err.type === "entity.too.large" || status === 413;
    const message = tooLarge
      ? `The request to ${req.method} ${req.path} was ${err.length || "?"} bytes, over the ${err.limit || "?"}-byte limit.`
      : (err.message || "Request failed");
    appendErrorLog(logPath, "SERVER", `Request failed: ${req.method} ${req.path} (${status})`, err.stack || message);
    if (res.headersSent) return next(err);
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, status });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    app.get("*", async (req, res, next) => {
      const url = req.originalUrl;
      try {
        const templatePath = path.resolve(process.cwd(), "index.html");
        let template = fs.readFileSync(templatePath, "utf-8");
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ "Content-Type": "text/html" }).end(template);
      } catch (e: any) {
        vite.ssrFixStacktrace(e);
        next(e);
      }
    });
  } else {
    // The packaged server is CommonJS next to index.html, so __dirname is that folder.
    // `tsx server.ts` is ESM: __dirname is missing or ".", and import.meta.url is this file.
    const distPath = resolveStaticDir();
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Full-stack Forensic Server running on http://localhost:${PORT}`);
  });
}

startServer();
