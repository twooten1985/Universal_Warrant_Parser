/**
 * Plain-language summary of a media file's Google sidecar JSON ("<name>.json").
 * Empty fields are hidden. Raw field names and the full JSON appear only inside
 * the "Source" section, which starts collapsed.
 */
import { useEffect, useMemo, useState } from 'react';
import type { UploadedFile } from '../types';
import {
  formatInZone,
  parseGoogleSidecar,
  sidecarTimeLines,
  type GoogleSidecarInfo,
  type SidecarFact,
} from '../lib/googleSidecar';
import { osmLink } from '../lib/locationRecord';

export interface SidecarLoad {
  name: string;
  raw: string;
  info: GoogleSidecarInfo;
}

function looksLikeJson(text: string | undefined): text is string {
  const t = (text || '').trimStart();
  return t.startsWith('{');
}

export function useGoogleSidecar(file: UploadedFile, sidecar: UploadedFile | null | undefined): { state: 'idle' | 'loading' | 'none' | 'ready' | 'error'; data: SidecarLoad | null } {
  // Inline sidecar text is parsed during render, so the panel is ready on first paint.
  const inline = useMemo(() => {
    if (!sidecar || !looksLikeJson(sidecar.content)) return null;
    const info = parseGoogleSidecar(sidecar.content);
    return info ? { name: sidecar.name, raw: sidecar.content, info } : null;
  }, [sidecar?.name, sidecar?.content]);
  const [state, setState] = useState<'idle' | 'loading' | 'none' | 'ready' | 'error'>(inline ? 'ready' : 'idle');
  const [data, setData] = useState<SidecarLoad | null>(inline);
  useEffect(() => {
    let alive = true;
    if (inline) {
      setData(inline);
      setState('ready');
      return;
    }
    setData(null);
    if (sidecar && looksLikeJson(sidecar.content)) {
      const info = parseGoogleSidecar(sidecar.content);
      if (info) {
        setData({ name: sidecar.name, raw: sidecar.content, info });
        setState('ready');
      } else setState('error');
      return;
    }
    if (!file.sourcePath && !sidecar?.sourcePath) {
      setState('none');
      return;
    }
    setState('loading');
    const params = new URLSearchParams();
    if (file.sourcePath) params.set('path', file.sourcePath);
    if (sidecar?.sourcePath) params.set('json', sidecar.sourcePath);
    fetch(`/api/media/sidecar?${params.toString()}`)
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then(body => {
        if (!alive) return;
        if (!body?.found || !body.raw || !body.info) {
          setState('none');
          return;
        }
        setData({ name: body.name, raw: body.raw, info: body.info });
        setState('ready');
      })
      .catch(() => alive && setState('error'));
    return () => { alive = false; };
  }, [file.sourcePath, file.name, sidecar?.sourcePath, sidecar?.content, sidecar?.name, inline]);
  return inline ? { state: 'ready', data: inline } : { state, data };
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] gap-2 py-0.5" data-sidecar-row={label}>
      <span className="text-[11px] text-slate-400">{label}</span>
      <span className="text-[11px] text-slate-100 break-words">{children}</span>
    </div>
  );
}

function When({ iso, offset, zone }: { iso: string | null; offset: number | null; zone?: string }) {
  if (!iso) return null;
  const main = zone && zone !== 'UTC' ? formatInZone(iso, zone) : `${iso.replace('T', ' ').replace(/\.\d{3}Z$/, '')} UTC`;
  const rest = sidecarTimeLines(iso, offset, undefined).filter(line => !(zone === 'UTC' && line.endsWith(' UTC')));
  return (
    <span>
      <span className="font-semibold">{main}</span>
      {rest.map(line => <span key={line} className="block text-[10px] text-slate-400">{line}</span>)}
    </span>
  );
}

const CHIP_STYLE: Record<string, string> = {
  Deleted: 'bg-rose-600 text-white',
  Trashed: 'bg-rose-500/80 text-white',
  Archived: 'bg-slate-600 text-white',
  Favorite: 'bg-amber-500 text-slate-950',
  Shared: 'bg-sky-600 text-white',
  'In Locked Folder': 'bg-violet-600 text-white',
  'Hidden from grid': 'bg-slate-700 text-slate-100',
};

function fact(list: SidecarFact[], label: string): SidecarFact | undefined {
  return list.find(f => f.label === label);
}

export function GoogleSidecarPanel({
  file,
  sidecar,
  timeZone,
  onOpenIp,
  onOpenMap,
}: {
  file: UploadedFile;
  sidecar?: UploadedFile | null;
  timeZone?: string;
  onOpenIp?: (ip: string) => void;
  onOpenMap?: () => void;
}) {
  const { state, data } = useGoogleSidecar(file, sidecar);
  const pretty = useMemo(() => {
    if (!data) return '';
    try { return JSON.stringify(JSON.parse(data.raw), null, 2); } catch { return data.raw; }
  }, [data]);
  if (state === 'loading') return <p className="text-[11px] text-slate-500">Reading Google details…</p>;
  if (state !== 'ready' || !data) {
    if (file.provider !== 'google') return null;
    return (
      <div id="media-google-sidecar" data-sidecar="none" className="rounded-xl border border-slate-800 bg-slate-950/40 p-3">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Google details</p>
        <p className="text-[11px] text-slate-500">{state === 'error' ? 'The matching .json file could not be read.' : `No ${file.name}.json file was found next to this file.`}</p>
      </div>
    );
  }
  const info = data.info;
  const off = info.tzOffsetSec;
  const uploaded = info.times.find(t => t.label === 'Uploaded to Google' && t.iso) || info.times.find(t => t.label.startsWith('Uploaded to Google') && t.iso);
  const created = info.times.find(t => t.label === 'Created at Google' && t.iso);
  const device = fact(info.source, 'Device') || fact(info.source, 'Device type');
  const app = fact(info.source, 'App');
  const madeWith = fact(info.source, 'Made with');
  const uploadedFrom = info.source.filter(f => f.label === 'Uploaded from').map(f => f.value).join(', ');
  const backup = fact(info.source, 'Backup method');
  const people = info.people.join(', ');
  const link = fact(info.source, 'Link');
  const folder = fact(info.status, 'Device folder') || fact(info.source, 'Device folder');
  const uploadStatus = fact(info.status, 'Upload status');
  const duration = fact(info.details, 'Duration');
  const resolution = fact(info.details, 'Resolution');
  const format = fact(info.details, 'Original format') || fact(info.details, 'File type');
  const codecs = [fact(info.details, 'Video codec')?.value, fact(info.details, 'Audio codec')?.value].filter(Boolean).join(' / ');
  const del = info.deleted;
  const chips = info.chips;
  const traced: SidecarFact[] = [
    ...info.times.map(t => ({ label: t.label, field: t.field, value: `${t.raw} (${t.unit})` })),
    ...info.timeStampInfo.map((t, i) => ({ label: `Time check ${i + 1} (${t.source})`, field: t.field, value: t.raw })),
    ...info.source, ...info.status, ...info.details,
    ...info.geo.map(g => ({ label: g.label, field: g.field, value: `${g.lat}, ${g.lng}${g.alt != null ? `, ${g.alt} m` : ''}` })),
  ];
  return (
    <div id="media-google-sidecar" data-sidecar="ready" data-sidecar-format={info.format} className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/40 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="mr-auto text-[10px] font-bold uppercase tracking-wider text-slate-400">Google details</p>
        {chips.map(chip => (
          <span key={chip} data-sidecar-chip={chip} className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${CHIP_STYLE[chip] || 'bg-slate-700 text-white'}`}>
            {chip}
            {chip === 'Deleted' && del?.deleteTimeIso ? ` ${formatInZone(del.deleteTimeIso, timeZone || 'UTC').slice(0, 10)}` : ''}
          </span>
        ))}
      </div>
      <div>
        {info.capture?.iso && <Row label="Captured"><When iso={info.capture.iso} offset={off} zone={timeZone} /></Row>}
        {uploaded?.iso && <Row label="Uploaded to Google"><When iso={uploaded.iso} offset={null} zone={timeZone} /></Row>}
        {!uploaded && created?.iso && <Row label="Added to Google"><When iso={created.iso} offset={null} zone={timeZone} /></Row>}
        {device && <Row label="Device">{device.value}</Row>}
        {app && <Row label="App">{app.value}</Row>}
        {madeWith && <Row label="Made with">{madeWith.value}</Row>}
        {uploadedFrom && <Row label="Uploaded from">{uploadedFrom}</Row>}
        {backup && <Row label="Backup">{backup.value}</Row>}
        {info.uploadIp && (
          <Row label="Upload IP">
            {onOpenIp ? (
              <button type="button" data-sidecar-ip={info.uploadIp} onClick={() => onOpenIp(info.uploadIp!)} className="font-mono text-sky-300 underline">
                {info.uploadIp}
              </button>
            ) : <span className="font-mono">{info.uploadIp}</span>}
          </Row>
        )}
        {info.location ? (
          <Row label="Location">
            <span className="font-mono text-amber-200">{info.location.lat.toFixed(6)}, {info.location.lng.toFixed(6)}</span>
            {info.location.alt != null && info.location.alt !== 0 && <span className="text-slate-400"> · {info.location.alt} m</span>}
            <span className="block text-[10px] text-slate-400">{info.location.label}</span>
            <span className="flex gap-3">
              {onOpenMap && <button type="button" onClick={onOpenMap} className="text-[11px] font-bold text-sky-300 underline">Show on case map</button>}
              <a href={osmLink(info.location.lat, info.location.lng)} target="_blank" rel="noreferrer" className="text-[11px] text-sky-300 underline">Open in maps</a>
            </span>
          </Row>
        ) : (info.hasGeoData === false || info.zeroGeoFields.length > 0) ? (
          <Row label="Location"><span className="text-slate-400">No location in metadata</span></Row>
        ) : null}
        {people && <Row label="People">{people}</Row>}
        {del && (del.deleteTimeIso || del.deleteSource) && (
          <Row label="Deleted">
            {del.deleteTimeIso ? <When iso={del.deleteTimeIso} offset={null} zone={timeZone} /> : 'Yes'}
            {del.deleteSource && <span className="block text-[10px] text-slate-400">By: {fact(info.status, 'Deleted by')?.value || del.deleteSource}</span>}
            {del.eligibleForUndelete != null && <span className="block text-[10px] text-slate-400">Can be restored: {del.eligibleForUndelete ? 'Yes' : 'No'}</span>}
          </Row>
        )}
        {del?.hardDeletionIso && <Row label="Removed for good after"><When iso={del.hardDeletionIso} offset={null} zone={timeZone} /></Row>}
        {folder && <Row label="Device folder">{folder.value}</Row>}
        {uploadStatus && <Row label="Upload status">{uploadStatus.value}</Row>}
        {duration && <Row label="Duration">{duration.value.replace(/ \(\d+ ms\)$/, '')}</Row>}
        {resolution && <Row label="Resolution">{resolution.value}</Row>}
        {format && <Row label="Format">{format.value}</Row>}
        {codecs && <Row label="Codecs">{codecs}</Row>}
        {info.title && info.title !== file.name && <Row label="Title">{info.title}</Row>}
        {info.description && <Row label="Description">{info.description}</Row>}
        {link && <Row label="Link"><a href={link.value} target="_blank" rel="noreferrer" className="text-sky-300 underline break-all">{link.value}</a></Row>}
      </div>
      {(info.times.length > 1 || info.timeStampInfo.length > 0) && (
        <details data-sidecar-section="times" className="rounded-lg border border-slate-800 px-2 py-1">
          <summary className="cursor-pointer text-[11px] font-bold text-slate-300">All recorded times</summary>
          <div className="pt-1">
            {info.times.filter(t => t.iso).map(t => <Row key={t.field} label={t.label}><When iso={t.iso} offset={off} zone={timeZone} /></Row>)}
            {info.timeStampInfo.map((t, i) => (
              <Row key={t.field} label={`Time check ${i + 1}`}>
                {t.iso ? <When iso={t.iso} offset={off} zone={timeZone} /> : t.raw}
                <span className="block text-[10px] text-slate-400">Reported by: {t.source}</span>
              </Row>
            ))}
          </div>
        </details>
      )}
      <details data-sidecar-section="source" className="rounded-lg border border-slate-800 px-2 py-1">
        <summary className="cursor-pointer text-[11px] font-bold text-slate-300">Source</summary>
        <div className="space-y-2 pt-1">
          <p className="text-[10px] text-slate-400">
            File: <span className="font-mono">{data.name}</span> · {info.format === 'photos-record' ? 'Google Photos record' : info.format === 'takeout' ? 'Google Takeout metadata' : 'JSON'}
          </p>
          <table className="w-full text-[10px]">
            <thead><tr className="text-slate-500"><th className="text-left font-semibold">Shown as</th><th className="text-left font-semibold">JSON field</th><th className="text-left font-semibold">Value</th></tr></thead>
            <tbody>
              {traced.map((f, i) => (
                <tr key={`${f.field}-${i}`} className="align-top">
                  <td className="pr-2 text-slate-300">{f.label}</td>
                  <td className="pr-2 font-mono text-slate-400 break-all">{f.field}</td>
                  <td className="font-mono text-slate-200 break-all">{f.raw ?? f.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <pre data-sidecar-raw className="max-h-72 overflow-auto rounded bg-black/60 p-2 text-[10px] leading-snug text-slate-200">{pretty}</pre>
        </div>
      </details>
    </div>
  );
}

/** Sidecar JSON files that could not be paired exactly, and Google media with no sidecar. */
export function UnpairedSidecars({ unpairedJson, mediaWithoutJson }: { unpairedJson: UploadedFile[]; mediaWithoutJson: UploadedFile[] }) {
  if (!unpairedJson.length && !mediaWithoutJson.length) return null;
  const show = (list: UploadedFile[]) => list.slice(0, 200).map(f => (
    <li key={`${f.relativePath || ''}::${f.name}`} className="font-mono text-[10px] text-slate-300 break-all">{f.relativePath || f.name}</li>
  ));
  return (
    <details id="media-unpaired-sidecars" className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-left">
      <summary className="cursor-pointer text-xs font-bold text-amber-700 dark:text-amber-300">
        Unpaired sidecars: {unpairedJson.length} JSON without an exact media match, {mediaWithoutJson.length} media without a JSON
      </summary>
      <p className="mt-1 text-[11px] text-slate-500">
        A sidecar is paired only when it is named exactly like the media file plus .json, in the same folder. Renamed or shortened names are listed here instead of being guessed.
      </p>
      {unpairedJson.length > 0 && (
        <div className="mt-2">
          <p className="text-[11px] font-bold text-slate-400">JSON files with no exact media match</p>
          <ul data-unpaired="json">{show(unpairedJson)}</ul>
          {unpairedJson.length > 200 && <p className="text-[10px] text-slate-500">…and {unpairedJson.length - 200} more</p>}
        </div>
      )}
      {mediaWithoutJson.length > 0 && (
        <div className="mt-2">
          <p className="text-[11px] font-bold text-slate-400">Media with no matching JSON</p>
          <ul data-unpaired="media">{show(mediaWithoutJson)}</ul>
          {mediaWithoutJson.length > 200 && <p className="text-[10px] text-slate-500">…and {mediaWithoutJson.length - 200} more</p>}
        </div>
      )}
    </details>
  );
}
