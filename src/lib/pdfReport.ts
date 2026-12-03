/**
 * The case report as a real, styled PDF: the same sections, colors, tables,
 * thumbnails and links as report.html (planCaseReport decides the content for both).
 * Links are PDF annotations: section links jump inside the PDF, web addresses open.
 * Thumbnails are downscaled JPEGs. The location map is drawn as vectors from the
 * coordinates and bundled boundary lines, so it never depends on map tiles.
 * Written page by page to a stream; evidence files are only read.
 */
import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';
import {
  EVIDENCE_TYPES,
  LOCATION_LIST_LIMIT,
  CASE_REPORT_VERSION,
  colorFor,
  evidenceType,
  formatWhen,
  labelFor,
  osmLink,
  planCaseReport,
  prepareCaseReport,
  redactIpValue,
  type AssembleReportArgs,
  providerCounts,
  type CaseReportCard,
  type CaseReportInput,
  type CaseReportOptions,
  type NumberedCard,
} from './caseReportHtml';
import { redactPiiText } from './portableCaseGenerator';
import { chipTextColor, normalizeTagColor } from './customTags';
import { jpegPoster } from './ffmpegFrames';
import { markerRadius, MARKER_COLOR, planStaticMap, type StaticMap } from './staticMap';
import { basemapFor } from './staticMapBasemap';

const URL_RE = /https?:\/\/[^\s<>"']+/g;
const INK = '#1a1d24';
const MUT = '#5b6472';
const LINE = '#d5d9e0';
const BLUE = '#2f6fd8';
const LINK = '#1d4ed8';
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 42;
const FOOTER_H = 26;
const CONTENT_W = PAGE_W - MARGIN * 2;

type Doc = InstanceType<typeof PDFDocument>;

interface Fonts {
  body: string;
  bold: string;
  mono: string;
  unicode: boolean;
}

/** System fonts with wide Unicode coverage when present; PDF standard fonts otherwise. */
function registerFonts(doc: Doc): Fonts {
  const win = process.env.WINDIR || 'C:\\Windows';
  const sets: Array<[string, string, string]> = [
    [path.join(win, 'Fonts', 'segoeui.ttf'), path.join(win, 'Fonts', 'segoeuib.ttf'), path.join(win, 'Fonts', 'consola.ttf')],
    [path.join(win, 'Fonts', 'arial.ttf'), path.join(win, 'Fonts', 'arialbd.ttf'), path.join(win, 'Fonts', 'cour.ttf')],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'],
    ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Courier New.ttf'],
  ];
  for (const [body, bold, mono] of sets) {
    try {
      if (!fs.existsSync(body) || !fs.existsSync(bold) || !fs.existsSync(mono)) continue;
      doc.registerFont('uwrp-body', body);
      doc.registerFont('uwrp-bold', bold);
      doc.registerFont('uwrp-mono', mono);
      return { body: 'uwrp-body', bold: 'uwrp-bold', mono: 'uwrp-mono', unicode: true };
    } catch {
      /* try the next set */
    }
  }
  return { body: 'Helvetica', bold: 'Helvetica-Bold', mono: 'Courier', unicode: false };
}

export async function writePdfReport(args: {
  destPath: string;
  report: AssembleReportArgs;
  onProgress?: (done: number, total: number, detail: string) => void;
}): Promise<{ pdfPath: string; images: number; placeholders: number; mapMarkers: number; mapCaptured: boolean; pages: number }> {
  const destPath = args.destPath;
  if (!destPath.toLowerCase().endsWith('.pdf')) throw new Error('The PDF report path must end in .pdf.');
  const prepared = prepareCaseReport({ ...args.report, basemapResolver: args.report.basemapResolver || basemapFor, embedMedia: false, linkLocalMedia: false });
  const input: CaseReportInput = prepared.input;
  const options: CaseReportOptions = prepared.options;
  const plan = planCaseReport(input, options);
  const zone = plan.zone;

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const doc = new PDFDocument({
    size: 'LETTER',
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: MARGIN + FOOTER_H },
    info: { Title: `${input.caseId || 'Case'} report`, Creator: `Universal Warrant Return Parser ${input.appVersion || CASE_REPORT_VERSION}` },
  });
  const out = fs.createWriteStream(destPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('finish', () => resolve());
    out.on('error', reject);
    doc.on('error', reject);
  });
  doc.pipe(out);
  const fonts = registerFonts(doc);
  const clean = (value: unknown): string => {
    const text = String(value ?? '');
    // Standard PDF fonts only cover Latin-1. Keep the text readable instead of garbled.
    return fonts.unicode ? text : text.replace(/[\u2190-\u2193]/g, '^').replace(/[^\u0009\u000a\u000d\u0020-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]/g, '?');
  };
  const bottom = () => PAGE_H - MARGIN - FOOTER_H;
  let pageNo = 0;
  const footer = () => {
    pageNo += 1;
    const savedY = doc.y;
    const savedX = doc.x;
    const oldBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = PAGE_H - MARGIN - 12;
    doc.save();
    doc.moveTo(MARGIN, y - 6).lineTo(PAGE_W - MARGIN, y - 6).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.restore();
    doc.font(fonts.body).fontSize(8).fillColor(MUT);
    doc.text(clean(`${input.caseId || 'Case'} · Universal Warrant Return Parser ${input.appVersion || CASE_REPORT_VERSION}`), MARGIN, y, { width: CONTENT_W * 0.75, lineBreak: false });
    doc.text(`Page ${pageNo}`, MARGIN, y, { width: CONTENT_W, align: 'right', lineBreak: false });
    doc.page.margins.bottom = oldBottom;
    doc.x = savedX;
    doc.y = savedY;
  };
  doc.on('pageAdded', footer);
  footer();

  const usedDest = new Set<string>();
  const destination = (id: string) => {
    if (!id || usedDest.has(id)) return;
    usedDest.add(id);
    doc.addNamedDestination(id, 'XYZ', MARGIN, Math.max(0, doc.y - 4), null);
  };
  const ensure = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };
  const font = (kind: 'body' | 'bold' | 'mono', size: number, color = INK) => {
    doc.font(fonts[kind]).fontSize(size).fillColor(color);
  };
  let images = 0;
  let placeholders = 0;
  let mapMarkers = 0;
  let mapCaptured = false;

  // ---------- header ----------
  destination('top');
  doc.save();
  doc.rect(0, 0, PAGE_W, 8).fill(INK);
  doc.restore();
  const logo = logoBuffer(input.logoDataUrl);
  const headTop = MARGIN;
  let textLeft = MARGIN;
  if (logo) {
    try {
      doc.image(logo, MARGIN, headTop, { fit: [150, 90] });
      textLeft = MARGIN + 166;
    } catch {
      textLeft = MARGIN;
    }
  }
  font('bold', 20);
  doc.text(clean(input.caseId || 'Case report'), textLeft, headTop, { width: PAGE_W - MARGIN - textLeft });
  doc.moveDown(0.2);
  const labelW = 96;
  for (const [label, value] of plan.headerRows) {
    const y = doc.y;
    font('body', 10, MUT);
    doc.text(clean(label), textLeft, y, { width: labelW });
    font('body', 10, INK);
    doc.text(clean(value), textLeft + labelW, y, { width: PAGE_W - MARGIN - textLeft - labelW });
    doc.y = Math.max(doc.y, y + 13);
  }
  if (input.notes) {
    doc.moveDown(0.3);
    font('body', 10, INK);
    doc.text(clean(input.notes), textLeft, doc.y, { width: PAGE_W - MARGIN - textLeft });
  }
  doc.y = Math.max(doc.y, headTop + (logo ? 96 : 0)) + 8;
  doc.save();
  doc.moveTo(MARGIN, doc.y).lineTo(PAGE_W - MARGIN, doc.y).lineWidth(2).strokeColor(INK).stroke();
  doc.restore();
  doc.y += 14;

  // ---------- summary ----------
  drawSummary();

  // ---------- jump-to chips ----------
  {
    ensure(40);
    font('bold', 10, MUT);
    doc.text('Jump to section:', MARGIN, doc.y + 4, { lineBreak: false });
    let x = MARGIN + doc.widthOfString('Jump to section:') + 10;
    let y = doc.y - 4;
    for (const [id, label, count] of plan.chipRows) {
      font('bold', 9, BLUE);
      const text = clean(`${label}  ${count}`);
      const w = doc.widthOfString(text) + 18;
      if (x + w > PAGE_W - MARGIN) {
        x = MARGIN;
        y += 22;
      }
      doc.save();
      doc.roundedRect(x, y, w, 17, 4).fillAndStroke('#f0f5ff', BLUE);
      doc.restore();
      font('bold', 9, BLUE);
      doc.text(text, x + 9, y + 4.5, { lineBreak: false });
      doc.goTo(x, y, w, 17, id);
      x += w + 6;
    }
    doc.x = MARGIN;
    doc.y = y + 30;
  }

  // ---------- sections ----------
  if (plan.showAccount) {
    section('sec-account', 'Account info', plan.typeCounts.account, 'account');
    if (!input.accounts.length) muted('No account records were parsed.');
    else {
      table(
        [
          { label: 'Provider', width: 62 },
          { label: 'Account', width: 92 },
          { label: 'Email', width: 96 },
          { label: 'Phone', width: 64 },
          { label: 'Created', width: 72 },
          { label: 'Registration IP', width: 70, mono: true },
          { label: 'Source file', width: CONTENT_W - 456, mono: true },
        ],
        input.accounts.map(account => [
          { text: account.provider || '' },
          { text: account.username || account.userId || account.displayName || '' },
          { text: options.redactPii ? (redactPiiText(account.email) || '') : (account.email || '') },
          { text: options.redactPii ? (redactPiiText(account.phone) || '') : (account.phone || '') },
          { text: formatWhen(account.createdDate || '', zone) },
          { text: redactIpValue(account.registrationIp || '', options) },
          { text: account.sourceFile || '' },
        ])
      );
    }
  }

  if (plan.showMessages) {
    section('sec-messages', 'Messages', plan.typeCounts.message, 'message');
    if (!plan.messages.length) muted('No messages in this report.');
    let index = 0;
    for (const [name, items] of plan.groups) {
      ensure(60);
      band(`${name}  (${items.length})`);
      for (const item of items) {
        index += 1;
        args.onProgress?.(index, plan.messages.length, item.card.id);
        await card(item, '');
      }
    }
  }

  if (plan.showTimeline) {
    section('sec-timeline', 'Timeline', plan.timeline.length, 'timeline');
    let index = 0;
    for (const typeId of plan.timelineTypes) {
      const items = plan.timelineByType.get(typeId) || [];
      const type = evidenceType(typeId);
      ensure(50);
      subsection(`type-${typeId}`, type.label, items.length, type.color);
      if (!items.length) muted('None in this report.');
      for (const item of items) {
        index += 1;
        args.onProgress?.(index, plan.timeline.length, item.card.id);
        await card(item, '');
      }
    }
  }

  if (plan.showMedia) {
    section('sec-media', 'Media', plan.typeCounts.media, 'media');
    if (!plan.media.length) muted('No media in this report.');
    const colW = (CONTENT_W - 14) / 2;
    for (let i = 0; i < plan.media.length; i += 2) {
      args.onProgress?.(i + 1, plan.media.length, plan.media[i].card.media?.name || plan.media[i].card.id);
      const pair = plan.media.slice(i, i + 2);
      const heights = pair.map(item => mediaTileHeight(item, colW));
      const rowH = Math.max(...heights);
      ensure(rowH + 12);
      const top = doc.y;
      for (let k = 0; k < pair.length; k++) {
        const item = pair[k];
        await mediaTile(item, MARGIN + k * (colW + 14), top, colW, rowH);
      }
      doc.x = MARGIN;
      doc.y = top + rowH + 12;
    }
  }

  if (plan.showLocations) {
    section('sec-locations', 'Locations', plan.typeCounts.location, 'location');
    drawMapCapture();
    if (!plan.locations.length) muted('No coordinates were included.');
    else drawLocations();
  }

  if (plan.showEntities) {
    section('sec-entities', 'Entity overlaps', plan.typeCounts.entity, 'entity');
    if (!plan.entities.length) muted('No shared identifiers were included.');
    else {
      table(
        [
          { label: 'Value', width: 130, mono: true },
          { label: 'Type', width: 60 },
          { label: 'Providers', width: 90 },
          { label: 'Where it appeared', width: CONTENT_W - 280 },
        ],
        plan.entities.map(entity => [
          { text: entity.value },
          { text: entity.type },
          { text: entity.providers.join(', ') },
          { text: entity.detail },
        ])
      );
    }
  }

  if (plan.showSources) {
    section('sec-sources', 'Sources', plan.typeCounts.source, 'source');
    const w = (CONTENT_W - 170 - 120) / 6;
    table(
      [
        { label: 'Source file', width: 170, mono: true },
        { label: 'Hash', width: 120, mono: true },
        { label: 'Messages', width: w },
        { label: 'Connections', width: w },
        { label: 'Files', width: w },
        { label: 'Calls', width: w },
        { label: 'Profiles', width: w },
        { label: 'Other', width: w },
      ],
      input.sources.length
        ? input.sources.map(source => [
          { text: source.name },
          { text: source.hash || 'not computed' },
          { text: String(source.messages) },
          { text: String(source.connections) },
          { text: String(source.files) },
          { text: String(source.calls) },
          { text: String(source.profiles) },
          { text: String(source.other) },
        ])
        : [[{ text: 'No source files were recorded.' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }]]
    );
    const t = input.totals;
    doc.moveDown(0.5);
    font('body', 9.5, INK);
    doc.text(clean(`Record counts for the whole case, including zeros: messages ${t.messages}, connections ${t.connections}, files ${t.files}, calls ${t.calls}, profiles ${t.profiles}, other ${t.other}, media ${t.media}, locations ${t.locations}.`), MARGIN, doc.y, { width: CONTENT_W });
    doc.moveDown(0.3);
    doc.text('The original evidence was not modified by this report.', { width: CONTENT_W });
    doc.text(clean(`Generated by Universal Warrant Return Parser ${input.appVersion || CASE_REPORT_VERSION}. Machine paths are not published in this report.`), { width: CONTENT_W });
  }

  doc.end();
  await done;
  return { pdfPath: destPath, images, placeholders, mapMarkers, mapCaptured, pages: pageNo };

  // ---------- helpers (hoisted) ----------

  function muted(text: string) {
    font('body', 10, MUT);
    doc.text(clean(text), MARGIN, doc.y, { width: CONTENT_W });
    doc.moveDown(0.4);
  }

  function section(id: string, title: string, count: number, typeId: string) {
    doc.addPage();
    const color = typeId === 'timeline' ? INK : colorFor(typeId);
    const y = doc.y;
    destination(id);
    doc.save();
    doc.rect(MARGIN, y, 6, 24).fill(color);
    doc.restore();
    font('bold', 16, INK);
    doc.text(clean(title), MARGIN + 14, y + 4, { continued: true, lineBreak: false });
    font('body', 12, MUT);
    doc.text(`  (${count})`, { lineBreak: false });
    font('bold', 9, BLUE);
    const topText = fonts.unicode ? '↑ top' : 'Top';
    const tw = doc.widthOfString(topText);
    doc.text(topText, PAGE_W - MARGIN - tw, y + 8, { lineBreak: false });
    doc.goTo(PAGE_W - MARGIN - tw - 2, y + 6, tw + 4, 14, 'top');
    doc.x = MARGIN;
    doc.y = y + 34;
  }

  function subsection(id: string, title: string, count: number, color: string) {
    const y = doc.y + 4;
    destination(id);
    doc.save();
    doc.rect(MARGIN, y, 6, 18).fill(color);
    doc.restore();
    font('bold', 12.5, INK);
    doc.text(clean(title), MARGIN + 12, y + 3, { continued: true, lineBreak: false });
    font('body', 10, MUT);
    doc.text(`  (${count})`, { lineBreak: false });
    doc.x = MARGIN;
    doc.y = y + 26;
  }

  function band(text: string) {
    const y = doc.y;
    doc.save();
    doc.rect(MARGIN, y, CONTENT_W, 20).fill('#eef1f5');
    doc.restore();
    font('bold', 10.5, INK);
    doc.text(clean(text), MARGIN + 8, y + 5, { width: CONTENT_W - 16, lineBreak: false, ellipsis: true });
    doc.x = MARGIN;
    doc.y = y + 28;
  }

  function richText(value: string, x: number, width: number) {
    const text = clean(value || '');
    const urls = text.match(URL_RE) || [];
    if (!urls.length) {
      doc.text(text, x, doc.y, { width });
      return;
    }
    const parts = text.split(URL_RE);
    doc.x = x;
    for (let i = 0; i < parts.length; i++) {
      const url = urls[i];
      const last = i === parts.length - 1 || (!url && !parts[i + 1]);
      if (parts[i]) {
        doc.fillColor(INK).text(parts[i], { width, continued: !!url || !last, underline: false, link: null as unknown as string });
      }
      if (url) {
        const more = i < parts.length - 1 && !!parts[i + 1];
        doc.fillColor(LINK).text(url, { width, link: url, underline: true, continued: more });
      }
    }
    doc.fillColor(INK);
  }

  function cardFields(c: CaseReportCard): Array<[string, string, boolean]> {
    const rows: Array<[string, string, boolean]> = [];
    if (c.categoryNote) rows.push(['Category', c.categoryNote, false]);
    if (c.ipAddress) rows.push(['IP', c.ipAddress, true]);
    if (c.location) rows.push(['Location', c.location, false]);
    if (c.metaSource) rows.push(['Time and place from', c.metaSource, false]);
    if (c.sourceFile) rows.push(['Source file', c.sourceFile, true]);
    return rows;
  }

  function who(c: CaseReportCard) {
    return c.recipient ? `${c.sender || 'Unknown'} → ${c.recipient}` : (c.sender || 'Unknown');
  }

  function measureCard(item: NumberedCard, width: number): number {
    const c = item.card;
    const inner = width - 20;
    let h = 18 + 10;
    font('mono', 8.5);
    h += doc.heightOfString(clean(formatWhen(c.timestamp, zone)), { width: inner });
    font('bold', 10.5);
    h += doc.heightOfString(clean(who(c)), { width: inner }) + 4;
    font('body', 10);
    if (c.content) h += doc.heightOfString(clean(c.content), { width: inner }) + 4;
    for (const [, value, mono] of cardFields(c)) {
      font(mono ? 'mono' : 'body', mono ? 8.5 : 9.5);
      h += Math.max(12, doc.heightOfString(clean(value), { width: inner - 84 })) + 2;
    }
    if (c.tagChips?.length) h += 18;
    if (c.notes) {
      font('body', 9.5);
      h += doc.heightOfString(clean(c.notes), { width: inner - 16 }) + 30;
    }
    if (c.mediaNote) {
      font('bold', 9);
      h += doc.heightOfString(clean(c.mediaNote), { width: inner - 16 }) + 18;
    }
    if (c.media && plan.showMedia) h += 150 + 44;
    return h + 10;
  }

  async function card(item: NumberedCard, idSuffix: string) {
    const c = item.card;
    const width = CONTENT_W;
    const inner = width - 20;
    const height = measureCard(item, width);
    const fits = height <= bottom() - MARGIN;
    if (fits) ensure(height + 8);
    else ensure(120);
    const x = MARGIN;
    const top = doc.y;
    const typeId = idSuffix === '-media' ? 'media' : (c.category || 'other');
    destination(`${c.id}${idSuffix}`);
    const exhibit = c.tagged && item.exhibit > 0 ? `EXHIBIT-${item.exhibit}` : '—';
    doc.save();
    doc.rect(x, top, width, 18).fill(colorFor(typeId));
    doc.restore();
    font('bold', 9, '#ffffff');
    doc.text(clean(`${exhibit} · ${labelFor(typeId)}`), x + 9, top + 5, { width: inner, lineBreak: false });
    doc.x = x + 10;
    doc.y = top + 26;
    font('mono', 8.5, MUT);
    doc.text(clean(formatWhen(c.timestamp, zone)), x + 10, doc.y, { width: inner });
    font('bold', 10.5, INK);
    doc.text(clean(who(c)), x + 10, doc.y + 1, { width: inner });
    doc.y += 3;
    if (c.content) {
      font('body', 10, INK);
      richText(c.content, x + 10, inner);
      doc.y += 3;
    }
    for (const [label, value, mono] of cardFields(c)) {
      const y = doc.y;
      font('body', 9, MUT);
      doc.text(clean(label), x + 10, y, { width: 80 });
      font(mono ? 'mono' : 'body', mono ? 8.5 : 9.5, INK);
      doc.text(clean(value), x + 94, y, { width: inner - 84 });
      if (label === 'Source file' && c.media) doc.goTo(x + 94, y, inner - 84, doc.y - y, `${c.id}${idSuffix}`);
      doc.y = Math.max(doc.y, y + 12) + 1;
    }
    if (c.tagChips?.length) {
      let cx = x + 10;
      const cy = doc.y + 2;
      for (const chip of c.tagChips) {
        const color = normalizeTagColor(chip.color, '#334155');
        font('bold', 8.5);
        const label = clean(chip.name);
        const w = doc.widthOfString(label) + 14;
        if (cx + w > x + width - 10) break;
        doc.save();
        doc.roundedRect(cx, cy, w, 13, 6.5).fill(color);
        doc.restore();
        font('bold', 8.5, chipTextColor(color));
        doc.text(label, cx + 7, cy + 2.5, { lineBreak: false });
        cx += w + 4;
      }
      doc.x = x + 10;
      doc.y = cy + 17;
    }
    if (c.notes) {
      font('body', 9.5);
      const nh = doc.heightOfString(clean(c.notes), { width: inner - 16 }) + 22;
      const ny = doc.y + 4;
      doc.save();
      doc.roundedRect(x + 10, ny, inner, nh, 4).fillAndStroke('#fffbeb', '#fde68a');
      doc.restore();
      font('bold', 7.5, '#78350f');
      doc.text('EXAMINER NOTES', x + 18, ny + 5, { width: inner - 16 });
      font('body', 9.5, '#78350f');
      doc.text(clean(c.notes), x + 18, doc.y + 1, { width: inner - 16 });
      doc.y = ny + nh + 4;
    }
    if (c.mediaNote) {
      font('bold', 9);
      const mh = doc.heightOfString(clean(c.mediaNote), { width: inner - 16 }) + 12;
      const my = doc.y + 4;
      doc.save();
      doc.roundedRect(x + 10, my, inner, mh, 4).fillAndStroke('#fffbeb', '#fde68a');
      doc.restore();
      font('bold', 9, '#78350f');
      doc.text(clean(c.mediaNote), x + 18, my + 6, { width: inner - 16 });
      doc.y = my + mh + 4;
    }
    if (c.media && plan.showMedia) {
      await thumb(c, x + 10, doc.y + 4, 220, 140);
      doc.y += 4;
      mediaFields(c, x + 10, inner);
    }
    const end = doc.y + 8;
    if (fits && doc.page && end > top) {
      doc.save();
      doc.roundedRect(x, top, width, end - top, 6).lineWidth(0.8).strokeColor(LINE).stroke();
      doc.restore();
    }
    doc.x = MARGIN;
    doc.y = end + 8;
  }

  function mediaFields(c: CaseReportCard, x: number, width: number) {
    const m = c.media!;
    const rows: Array<[string, string]> = [['File', m.name], ['SHA-256', m.sha256 || 'not computed'], ['MD5', m.md5 || 'not computed']];
    for (const [label, value] of rows) {
      const y = doc.y;
      font('body', 8.5, MUT);
      doc.text(label, x, y, { width: 56 });
      font('mono', 7.5, INK);
      doc.text(clean(value), x + 58, y, { width: width - 58 });
      doc.y = Math.max(doc.y, y + 10) + 1;
    }
    if (m.matchLabel) {
      font('bold', 8.5);
      const label = clean(m.matchLabel);
      const w = doc.widthOfString(label) + 14;
      const y = doc.y + 3;
      doc.save();
      doc.roundedRect(x, y, w, 14, 7).fill('#fee2e2');
      doc.restore();
      font('bold', 8.5, '#991b1b');
      doc.text(label, x + 7, y + 3, { lineBreak: false });
      doc.x = x;
      doc.y = y + 18;
    }
  }

  async function thumb(c: CaseReportCard, x: number, y: number, w: number, h: number) {
    const m = c.media!;
    doc.save();
    doc.rect(x, y, w, h).fill('#0c0d10');
    doc.restore();
    const poster = m.sourcePath ? await jpegPoster(m.sourcePath, !!options.blurImages) : null;
    let drawn = false;
    if (poster) {
      try {
        doc.image(poster, x, y, { fit: [w, h], align: 'center', valign: 'center' });
        images += 1;
        drawn = true;
      } catch {
        drawn = false;
      }
    }
    if (!drawn) {
      placeholders += 1;
      font('bold', 9, '#ffffff');
      doc.text(clean(m.kind === 'video' ? `Video: ${m.name}` : m.name), x + 10, y + h / 2 - 12, { width: w - 20, align: 'center' });
      font('body', 8, '#cbd5e1');
      doc.text('Preview not available', x + 10, doc.y + 2, { width: w - 20, align: 'center' });
    }
    if (m.kind === 'video' && drawn) {
      doc.save();
      doc.circle(x + w / 2, y + h / 2, 16).fillOpacity(0.75).fill('#111111');
      doc.polygon([x + w / 2 - 5, y + h / 2 - 8], [x + w / 2 - 5, y + h / 2 + 8], [x + w / 2 + 8, y + h / 2]).fillOpacity(1).fill('#ffffff');
      doc.restore();
    }
    if (m.href && m.href.startsWith('files/')) doc.link(x, y, w, h, m.href);
    doc.x = x;
    doc.y = y + h + 4;
  }

  function mediaTileHeight(item: NumberedCard, width: number): number {
    const c = item.card;
    font('bold', 9.5);
    const name = doc.heightOfString(clean(who(c)), { width: width - 20 });
    return 18 + 8 + 12 + name + 6 + 140 + 8 + 40 + (c.media?.matchLabel ? 18 : 0) + (c.tagChips?.length ? 17 : 0) + 8;
  }

  async function mediaTile(item: NumberedCard, x: number, top: number, width: number, height: number) {
    const c = item.card;
    const suffix = c.category === 'media' ? '' : '-media';
    doc.y = top;
    destination(`${c.id}${suffix}`);
    const exhibit = c.tagged && item.exhibit > 0 ? `EXHIBIT-${item.exhibit}` : '—';
    doc.save();
    doc.rect(x, top, width, 18).fill(colorFor('media'));
    doc.restore();
    font('bold', 9, '#ffffff');
    doc.text(clean(`${exhibit} · ${labelFor('media')}`), x + 9, top + 5, { width: width - 18, lineBreak: false });
    font('mono', 8, MUT);
    doc.text(clean(formatWhen(c.timestamp, zone)), x + 10, top + 25, { width: width - 20, lineBreak: false, ellipsis: true });
    font('bold', 9.5, INK);
    doc.text(clean(who(c)), x + 10, doc.y + 1, { width: width - 20 });
    if (c.media) {
      await thumb(c, x + 10, doc.y + 4, width - 20, 140);
      mediaFields(c, x + 10, width - 20);
    }
    if (c.tagChips?.length) {
      let cx = x + 10;
      const cy = doc.y + 2;
      for (const chip of c.tagChips) {
        const color = normalizeTagColor(chip.color, '#334155');
        font('bold', 8);
        const label = clean(chip.name);
        const w = doc.widthOfString(label) + 12;
        if (cx + w > x + width - 10) break;
        doc.save();
        doc.roundedRect(cx, cy, w, 12, 6).fill(color);
        doc.restore();
        font('bold', 8, chipTextColor(color));
        doc.text(label, cx + 6, cy + 2.5, { lineBreak: false });
        cx += w + 4;
      }
    }
    doc.save();
    doc.roundedRect(x, top, width, height, 6).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.restore();
  }

  interface Column { label: string; width: number; mono?: boolean }
  interface Cell { text: string; link?: string; goTo?: string; color?: string; bold?: boolean }

  function table(columns: Column[], rows: Cell[][]) {
    const pad = 4;
    const header = () => {
      ensure(40);
      const y = doc.y;
      font('bold', 8.5, MUT);
      let hh = 0;
      for (const col of columns) hh = Math.max(hh, doc.heightOfString(col.label, { width: col.width - pad * 2 }));
      doc.save();
      doc.rect(MARGIN, y, CONTENT_W, hh + pad * 2).fill('#f1f3f6');
      doc.restore();
      let x = MARGIN;
      for (const col of columns) {
        font('bold', 8.5, MUT);
        doc.text(col.label, x + pad, y + pad, { width: col.width - pad * 2 });
        x += col.width;
      }
      doc.y = y + hh + pad * 2;
    };
    header();
    for (const row of rows) {
      let rh = 0;
      for (let i = 0; i < columns.length; i++) {
        const col = columns[i];
        const cell = row[i] || { text: '' };
        font(cell.bold ? 'bold' : (col.mono ? 'mono' : 'body'), col.mono ? 8 : 9);
        rh = Math.max(rh, doc.heightOfString(clean(cell.text), { width: col.width - pad * 2 }));
      }
      rh += pad * 2;
      if (doc.y + rh > bottom()) {
        doc.addPage();
        header();
      }
      const y = doc.y;
      let x = MARGIN;
      for (let i = 0; i < columns.length; i++) {
        const col = columns[i];
        const cell = row[i] || { text: '' };
        font(cell.bold ? 'bold' : (col.mono ? 'mono' : 'body'), col.mono ? 8 : 9, cell.color || (cell.link || cell.goTo ? LINK : INK));
        doc.text(clean(cell.text), x + pad, y + pad, { width: col.width - pad * 2, underline: !!(cell.link || cell.goTo) });
        const th = doc.y - (y + pad);
        if (cell.link) doc.link(x + pad, y + pad, col.width - pad * 2, th, cell.link);
        if (cell.goTo) doc.goTo(x + pad, y + pad, col.width - pad * 2, th, cell.goTo);
        x += col.width;
      }
      doc.save();
      doc.moveTo(MARGIN, y + rh).lineTo(PAGE_W - MARGIN, y + rh).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.restore();
      doc.x = MARGIN;
      doc.y = y + rh;
    }
    doc.moveDown(0.5);
  }

  function drawSummary() {
    const types = EVIDENCE_TYPES.filter(type => plan.included.has(type.id));
    const slices = types.map(type => ({ ...type, count: plan.typeCounts[type.id] || 0 })).filter(type => type.count > 0);
    const total = slices.reduce((sum, slice) => sum + slice.count, 0);
    const byProvider = providerCounts(plan.summaryCards, input.providerName);
    const rowH = 15;
    const rows = 1 + 1 + types.length + 1 + byProvider.size + (plan.included.has('source') ? 1 : 0);
    const boxH = Math.max(150, 30 + rows * rowH + 16);
    ensure(boxH + 10);
    const top = doc.y;
    doc.save();
    doc.rect(MARGIN, top, CONTENT_W, boxH).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.rect(MARGIN, top, 4, boxH).fill(BLUE);
    doc.rect(MARGIN + 4, top, CONTENT_W - 4, 24).fill('#fafbfd');
    doc.restore();
    font('bold', 11, INK);
    doc.text('Report summary', MARGIN + 14, top + 7, { lineBreak: false });
    // donut
    const cx = MARGIN + 90;
    const cy = top + 24 + (boxH - 24) / 2;
    const r = 52;
    const ring = 18;
    doc.save();
    doc.circle(cx, cy, r).lineWidth(ring).strokeColor(LINE).stroke();
    let start = -Math.PI / 2;
    for (const slice of slices) {
      const sweep = total > 0 ? (slice.count / total) * Math.PI * 2 : 0;
      if (sweep <= 0) continue;
      const steps = Math.max(2, Math.ceil(sweep / 0.05));
      doc.moveTo(cx + r * Math.cos(start), cy + r * Math.sin(start));
      for (let k = 1; k <= steps; k++) {
        const a = start + (sweep * k) / steps;
        doc.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
      doc.lineWidth(ring).lineCap('butt').strokeColor(slice.color).stroke();
      const mid = start + sweep / 2;
      doc.goTo(cx + r * Math.cos(mid) - 8, cy + r * Math.sin(mid) - 8, 16, 16, slice.href.slice(1));
      start += sweep;
    }
    doc.restore();
    font('bold', 18, INK);
    doc.text(String(total), cx - 40, cy - 12, { width: 80, align: 'center', lineBreak: false });
    font('body', 8, MUT);
    doc.text('items', cx - 40, cy + 8, { width: 80, align: 'center', lineBreak: false });
    // table
    const tx = MARGIN + 190;
    const tw = CONTENT_W - 200;
    let y = top + 32;
    const line = (label: string, n: string, pct: string, opts: { swatch?: string; goTo?: string; group?: boolean; bold?: boolean; rule?: boolean } = {}) => {
      if (opts.rule) {
        doc.save();
        doc.moveTo(tx, y - 2).lineTo(tx + tw, y - 2).lineWidth(opts.bold ? 1.5 : 0.5).strokeColor(opts.bold ? INK : LINE).stroke();
        doc.restore();
      }
      if (opts.group) {
        font('bold', 7.5, MUT);
        doc.text(label.toUpperCase(), tx, y + 2, { width: tw, lineBreak: false, characterSpacing: 0.6 });
        y += rowH;
        return;
      }
      let lx = tx;
      if (opts.swatch) {
        doc.save();
        doc.roundedRect(tx, y + 2, 8, 8, 1.5).fill(opts.swatch);
        doc.restore();
        lx += 14;
      }
      font(opts.bold ? 'bold' : 'body', 9.5, opts.goTo ? INK : INK);
      doc.text(clean(label), lx, y, { width: tw - 120 - (lx - tx), lineBreak: false, ellipsis: true });
      if (opts.goTo) doc.goTo(lx, y, tw - 120 - (lx - tx), 12, opts.goTo);
      font('bold', 9.5, INK);
      doc.text(n, tx + tw - 120, y, { width: 60, align: 'right', lineBreak: false });
      font('body', 9.5, MUT);
      doc.text(pct, tx + tw - 56, y, { width: 56, align: 'right', lineBreak: false });
      y += rowH;
    };
    line('Items in this summary', String(total), '', { bold: true });
    line('By evidence type', '', '', { group: true, rule: true });
    for (const type of types) {
      const count = plan.typeCounts[type.id] || 0;
      line(type.label, String(count), `${total > 0 ? ((count / total) * 100).toFixed(1) : '0.0'}%`, { swatch: type.color, goTo: type.href.slice(1) });
    }
    line('By account / provider', '', '', { group: true, rule: true });
    for (const [provider, count] of byProvider) {
      line(provider, String(count), `${plan.summaryCards.length ? ((count / plan.summaryCards.length) * 100).toFixed(1) : '0.0'}%`, { swatch: evidenceType('account').color, goTo: plan.showAccount ? 'sec-account' : undefined });
    }
    if (plan.included.has('source')) line('Tagged vs events in the case', `${input.totals.tagged} / ${input.totals.events}`, '', { bold: true, rule: true, goTo: 'sec-sources' });
    doc.x = MARGIN;
    doc.y = top + boxH + 14;
  }

  function drawMap(map: StaticMap, x: number, y: number) {
    doc.save();
    doc.rect(x, y, map.width, map.height).fill(map.background);
    doc.rect(x, y, map.width, map.height).clip();
    doc.translate(x, y);
    for (const p of map.paths) {
      doc.path(p.d);
      doc.lineWidth(p.width);
      if (p.dash) doc.dash(p.dash[0], { space: p.dash[1] });
      else doc.undash();
      if (p.fill !== 'none') doc.fillAndStroke(p.fill, p.stroke);
      else doc.strokeColor(p.stroke).stroke();
    }
    doc.undash();
    doc.restore();
    font('body', 7.5, '#3d4450');
    for (const l of map.gridLabels) {
      if (l.x < 0 || l.x > map.width - 30 || l.y < 8 || l.y > map.height) continue;
      doc.text(l.text, x + l.x, y + l.y - 7, { lineBreak: false });
    }
    for (const m of map.markers) {
      const r = markerRadius(m.count) * 0.85;
      doc.save();
      doc.circle(x + m.x, y + m.y, r).lineWidth(1.4).fillAndStroke(MARKER_COLOR, '#ffffff');
      doc.restore();
      font('bold', m.n > 99 ? 6 : 7, '#ffffff');
      const label = String(m.n);
      const lw = doc.widthOfString(label);
      doc.text(label, x + m.x - lw / 2, y + m.y - 3.4, { lineBreak: false });
      doc.goTo(x + m.x - r, y + m.y - r, r * 2, r * 2, m.cardId || `loc-${m.n}`);
    }
    const s = map.scale;
    doc.save();
    doc.rect(x + s.x - 6, y + s.y - 14, s.length + 12, 26).fillOpacity(0.85).fill('#ffffff');
    doc.fillOpacity(1);
    doc.moveTo(x + s.x, y + s.y + 4).lineTo(x + s.x + s.length, y + s.y + 4)
      .moveTo(x + s.x, y + s.y).lineTo(x + s.x, y + s.y + 8)
      .moveTo(x + s.x + s.length, y + s.y).lineTo(x + s.x + s.length, y + s.y + 8)
      .lineWidth(1.6).strokeColor(INK).stroke();
    doc.restore();
    font('body', 7.5, INK);
    doc.text(clean(s.text), x + s.x - 20, y + s.y - 11, { width: s.length + 40, align: 'center', lineBreak: false });
    doc.save();
    doc.polygon([x + map.width - 24, y + 12], [x + map.width - 17, y + 30], [x + map.width - 31, y + 30]).fill(INK);
    doc.restore();
    font('bold', 8, INK);
    doc.text('N', x + map.width - 28, y + 32, { width: 8, align: 'center', lineBreak: false });
    doc.save();
    doc.rect(x, y, map.width, map.height).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.restore();
  }

  /** The picture taken with Capture on the Locations tab, above the offline map. */
  function drawMapCapture() {
    const capture = input.mapCapture;
    const buf = capture ? imageDataBuffer(capture.dataUrl) : null;
    if (!capture || !buf) return;
    let size: { width: number; height: number } | null = null;
    try {
      const img = (doc as any).openImage(buf) as { width: number; height: number };
      size = { width: img.width, height: img.height };
    } catch {
      size = null;
    }
    if (!size || size.width < 1 || size.height < 1) return;
    const scale = Math.min(CONTENT_W / size.width, 360 / size.height, 1.5);
    const w = size.width * scale;
    const h = size.height * scale;
    ensure(h + 40);
    destination('map-capture');
    const top = doc.y;
    doc.image(buf, MARGIN + (CONTENT_W - w) / 2, top, { width: w, height: h });
    doc.save();
    doc.rect(MARGIN + (CONTENT_W - w) / 2, top, w, h).lineWidth(0.8).strokeColor(LINE).stroke();
    doc.restore();
    doc.x = MARGIN;
    doc.y = top + h + 5;
    font('body', 8.5, MUT);
    const when = capture.capturedAt ? ` Captured ${formatWhen(capture.capturedAt, zone)}.` : '';
    doc.text(clean(`Map capture from the Locations tab.${when}${capture.caption ? ` ${capture.caption}` : ''}`), MARGIN, doc.y, { width: CONTENT_W });
    doc.moveDown(0.8);
    mapCaptured = true;
  }

  function drawLocations() {
    const points = plan.locations;
    const map = planStaticMap(points, { width: CONTENT_W, height: 330, basemap: input.basemap || null });
    mapMarkers = map.markers.length;
    ensure(map.height + 40);
    const top = doc.y;
    drawMap(map, MARGIN, top);
    doc.x = MARGIN;
    doc.y = top + map.height + 5;
    font('body', 8.5, MUT);
    doc.text(clean(`${map.plotted} point${map.plotted === 1 ? '' : 's'} in ${map.markers.length} marker${map.markers.length === 1 ? '' : 's'}. ${map.attribution} This map is drawn offline from the coordinates. It does not download map tiles.`), MARGIN, doc.y, { width: CONTENT_W });
    doc.moveDown(0.6);
    const markerOf = new Map<number, number>();
    for (const marker of map.markers) for (const index of marker.members) markerOf.set(index, marker.n);
    const shown = points.slice(0, LOCATION_LIST_LIMIT);
    const anchored = new Set<number>();
    const pad = 4;
    const cols = [44, 220, 140, CONTENT_W - 404];
    const head = () => {
      ensure(36);
      const y = doc.y;
      doc.save();
      doc.rect(MARGIN, y, CONTENT_W, 16).fill('#f1f3f6');
      doc.restore();
      font('bold', 8.5, MUT);
      let x = MARGIN;
      for (const [i, label] of ['Map #', 'Record', 'Coordinates', 'Captured'].entries()) {
        doc.text(label, x + pad, y + 4, { width: cols[i] - pad * 2, lineBreak: false });
        x += cols[i];
      }
      doc.y = y + 16;
    };
    head();
    for (let index = 0; index < shown.length; index++) {
      const point = shown[index];
      const n = markerOf.get(index);
      font('body', 9);
      const rh = Math.max(14, doc.heightOfString(clean(point.label), { width: cols[1] - pad * 2 })) + pad * 2;
      if (doc.y + rh > bottom()) {
        doc.addPage();
        head();
      }
      const y = doc.y;
      if (n && !anchored.has(n)) {
        anchored.add(n);
        destination(`loc-${n}`);
      }
      let x = MARGIN;
      font('bold', 9, MARKER_COLOR);
      doc.text(n ? String(n) : '', x + pad, y + pad, { width: cols[0] - pad * 2, align: 'right', lineBreak: false });
      x += cols[0];
      font('body', 9, point.cardId ? LINK : INK);
      doc.text(clean(point.label), x + pad, y + pad, { width: cols[1] - pad * 2, underline: !!point.cardId });
      if (point.cardId) doc.goTo(x + pad, y + pad, cols[1] - pad * 2, rh - pad * 2, point.cardId);
      x += cols[1];
      const coord = `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
      font('mono', 8.5, LINK);
      doc.text(coord, x + pad, y + pad, { width: cols[2] - pad * 2, link: osmLink(point.lat, point.lng), underline: true, lineBreak: false });
      x += cols[2];
      font('mono', 8, MUT);
      doc.text(clean(point.capturedAt || ''), x + pad, y + pad, { width: cols[3] - pad * 2, lineBreak: false, ellipsis: true });
      doc.save();
      doc.moveTo(MARGIN, y + rh).lineTo(PAGE_W - MARGIN, y + rh).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.restore();
      doc.x = MARGIN;
      doc.y = y + rh;
    }
    if (points.length > shown.length) muted(`${points.length - shown.length} more locations are on the map and in the case but not listed here.`);
  }
}

function imageDataBuffer(url: string): Buffer | null {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(url || '');
  if (!m) return null;
  try {
    const buf = Buffer.from(m[2], 'base64');
    return buf.length > 32 ? buf : null;
  } catch {
    return null;
  }
}

function logoBuffer(url: string): Buffer | null {
  const m = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url || '');
  if (!m) return null;
  try {
    const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
    return buf.length > 16 ? buf : null;
  } catch {
    return null;
  }
}
