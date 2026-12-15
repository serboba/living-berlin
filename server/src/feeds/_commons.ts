// Wikimedia Commons photos with their licence and author, for cards that show a picture (landmarks; reusable by any
// feed that has Commons file names, e.g. from Wikidata P18). One `action=query&prop=imageinfo` request per 50 files
// (the API's title limit), sequential, descriptive User-Agent, honours 429 + Retry-After and `maxlag`. Only freely
// licensed files are kept (CC0, public domain, CC BY, CC BY-SA); the browser loads the thumbnail straight from
// thumb/upload.wikimedia.org (Wikimedia's static media CDN, like map tiles) and never calls a Wikimedia API itself.
// Thumbnail width: upload.wikimedia.org only renders the standard steps (…, 250, 330, 500, 960, 1280, …); other widths
// answer HTTP 400 (checked Dec 2026: 640 px → 400). 500 px is ~1.5× the desktop card width.
import { USER_AGENT } from '../core/connector.ts';

const API = 'https://commons.wikimedia.org/w/api.php';
const BATCH = 50;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface CommonsPhoto {
  url: string; // thumbnail, 500 px wide (a standard thumbnail step; smaller originals as they are)
  w: number;
  h: number;
  page: string; // file description page on commons.wikimedia.org (author, licence, full resolution)
  author: string; // plain text
  license: string; // short name, e.g. "CC BY-SA 4.0", "Public domain"
  licenseUrl: string | null;
}

interface ImageInfo {
  thumburl?: string; thumbwidth?: number; thumbheight?: number; descriptionurl?: string; mime?: string;
  extmetadata?: Record<string, { value?: string } | undefined>;
}
interface QueryPage { title?: string; missing?: boolean; imageinfo?: ImageInfo[] }
interface QueryResponse {
  query?: { pages?: QueryPage[]; normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[] };
  error?: { code?: string; info?: string };
}

/** "http://commons.wikimedia.org/wiki/Special:FilePath/Brandenburger%20Tor%20morgens.jpg" (Wikidata P18) → file name. */
export function fileFromP18(v: string): string | null {
  const m = /Special:FilePath\/(.+)$/.exec(v);
  let name = m ? m[1] : v;
  try { name = decodeURIComponent(name); } catch { /* keep raw */ }
  name = name.replace(/^File:/i, '').replace(/_/g, ' ').trim();
  return name || null;
}

/** HTML (Commons "Artist" field) → short plain text. */
export function plainText(html: string | undefined, max = 90): string {
  let t = (html ?? '')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/\s+/g, ' ').replace(/^[\s,;:]+|[\s,;:]+$/g, '');
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t;
}

/** Commons "Artist" HTML → the author's name: drops boilerplate ("No machine-readable author provided. X assumed
 *  (based on copyright claims).", "Photograph by", "Quelle:") and trailing contact remarks. */
export function authorText(html: string | undefined): string {
  let t = plainText(html, 400)
    .replace(/^No machine-readable author provided\.\s*(.+?)\s+assumed \(based on copyright claims\)\.?$/i, '$1')
    .replace(/^(photograph(ed)? by|photo:|foto:|quelle:|author:|autor:)\s*/i, '')
    .replace(/\s*\((?:https?:\/\/)?www\.[^)]*\)\.?$/i, '')
    .replace(/\s*(Quellenangabe|Please credit|Bitte).*$/i, '')
    .replace(/\s*(\((talk|Diskussion)\))?\s*\d{1,2}:\d{2}, \d{1,2}\.? \S+ \d{4} \((UTC|CES?T)\)$/i, '') // wiki signature
    .replace(/[\s,.;:]+$/, '');
  if (t.length > 80) t = t.slice(0, 79).replace(/\s+\S*$/, '') + '…';
  return t;
}

/** Short licence name of a freely licensed file (CC0, PD, CC BY, CC BY-SA, FAL), or null for anything else. */
export function freeLicense(meta: Record<string, { value?: string } | undefined>): string | null {
  if ((meta.NonFree?.value ?? '').toLowerCase() === 'true') return null;
  const short = plainText(meta.LicenseShortName?.value, 60);
  const code = (meta.License?.value ?? '').toLowerCase().trim();
  if (/^cc0\b/.test(code) || /^cc0\b/i.test(short)) return 'CC0';
  if (/^pd\b/.test(code) || /^public domain\b/i.test(short)) return 'Public domain';
  const cc = /^cc-(by(?:-sa)?)-(\d(?:\.\d)?)(?:-([a-z]{2}))?$/.exec(code);
  if (cc) return `CC ${cc[1].toUpperCase()} ${cc[2]}${cc[3] ? ' ' + cc[3].toUpperCase() : ''}`;
  if (/^CC BY(-SA)? \d(\.\d)?( [A-Z]{2})?$/i.test(short)) return short.toUpperCase().replace(/^CC /, 'CC ');
  // Free Art License: free copyleft, like CC BY-SA (credit + link to the licence)
  if (/^fal\b/.test(code) || /^(FAL|Free Art Licen[cs]e)\b/i.test(short)) return 'Free Art License';
  return null; // GFDL-only, fair use, NC/ND, unknown → no picture
}

export function toPhoto(ii: ImageInfo | undefined, file = ''): CommonsPhoto | null {
  // thumbnails come from thumb.wikimedia.org (scaled) or upload.wikimedia.org (small originals), with utm_* tracking
  // parameters we drop
  if (!ii?.thumburl || !/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(ii.thumburl)) return null;
  if (ii.mime && !/^image\//.test(ii.mime)) return null;
  const meta = ii.extmetadata ?? {};
  const license = freeLicense(meta);
  if (!license) return null;
  const author = authorText(meta.Artist?.value) || 'unknown author'; // (Credit is mostly "Own work": no name)
  const lu = (meta.LicenseUrl?.value ?? '').trim();
  return {
    url: ii.thumburl.replace(/\?utm_[^#]*$/, ''),
    w: ii.thumbwidth ?? 0,
    h: ii.thumbheight ?? 0,
    page: ii.descriptionurl ? ii.descriptionurl.replace(/^(https?:)?\/\//, 'https://') : `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file.replace(/ /g, '_'))}`,
    author,
    license,
    licenseUrl: /^https?:\/\//.test(lu) ? lu.replace(/^http:/, 'https:') : null,
  };
}

async function query(titles: string[], width: number): Promise<QueryResponse> {
  const body = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', maxlag: '5', redirects: '1',
    prop: 'imageinfo', iiprop: 'url|extmetadata|mime', iiurlwidth: String(width),
    iiextmetadatafilter: 'LicenseShortName|License|LicenseUrl|Artist|Credit|NonFree',
    titles: titles.map((t) => 'File:' + t).join('|'),
  });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const retry = +(res.headers.get('retry-after') ?? '') || 0;
    if ((res.status === 429 || res.status === 503) && attempt < 3) { await sleep(Math.min(120, Math.max(5, retry || 10 * (attempt + 1))) * 1000); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} from commons.wikimedia.org`);
    const j = (await res.json()) as QueryResponse;
    if (j.error?.code === 'maxlag' && attempt < 3) { await sleep(Math.max(5, retry) * 1000); continue; }
    if (j.error) throw new Error(`Commons API: ${j.error.code ?? ''} ${j.error.info ?? ''}`.trim());
    return j;
  }
}

/**
 * Licence-checked thumbnails for Commons file names (without "File:"). Missing, non-free or unreadable files map to
 * null. A failed batch throws only when nothing at all came back (callers keep their last good result then).
 */
export async function commonsPhotos(files: string[], width = 500): Promise<{ photos: Map<string, CommonsPhoto | null>; requests: number; failed: number }> {
  const uniq = [...new Set(files)];
  const photos = new Map<string, CommonsPhoto | null>();
  let requests = 0, failed = 0;
  let lastErr: unknown = null;
  for (let i = 0; i < uniq.length; i += BATCH) {
    const batch = uniq.slice(i, i + BATCH);
    if (i) await sleep(1000);
    let j: QueryResponse;
    try { requests++; j = await query(batch, width); } catch (e) { failed++; lastErr = e; continue; }
    // map the API's normalized/redirected titles back to what we asked for
    const back = new Map<string, string>();
    for (const n of [...(j.query?.normalized ?? []), ...(j.query?.redirects ?? [])]) back.set(n.to, back.get(n.from) ?? n.from);
    for (const p of j.query?.pages ?? []) {
      if (!p.title) continue;
      let asked = p.title;
      while (back.has(asked)) asked = back.get(asked)!;
      const name = asked.replace(/^File:/, '');
      photos.set(name, p.missing ? null : toPhoto(p.imageinfo?.[0], name));
    }
    for (const f of batch) if (!photos.has(f)) photos.set(f, null);
  }
  if (uniq.length && !photos.size && lastErr) throw lastErr;
  return { photos, requests, failed };
}

/** Names that say a photo shows the Berlin Wall (German and English), and not the medieval town wall or Wallstraße. */
export const WALL_PHOTO = /(mauer(?!str)|\bwall\b|east ?side ?gallery|grenzanlage|hinterland)/i;
const NOT_WALL = /(stadtmauer|city wall|wallstra|karte|map\b|plan\b|tafel|sign\b|\.(svg|pdf|tif)$)/i;

/**
 * Commons files photographed within `radius` metres of a point whose names match `want` (geosearch on the File
 * namespace, nearest first). One request; politely the caller spaces several out. Empty on any failure.
 */
export async function nearbyFiles(lat: number, lon: number, radius: number, want: RegExp = WALL_PHOTO): Promise<string[]> {
  const q = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', maxlag: '5', list: 'geosearch', gsnamespace: '6',
    gscoord: `${lat}|${lon}`, gsradius: String(Math.round(Math.min(10000, Math.max(10, radius)))), gslimit: '30',
  });
  try {
    const res = await fetch(`${API}?${q}`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return [];
    const j = (await res.json()) as { query?: { geosearch?: { title: string; dist: number }[] } };
    return (j.query?.geosearch ?? []).map((g) => g.title.replace(/^File:/, '')).filter((t) => want.test(t) && !NOT_WALL.test(t) && /\.(jpe?g|png|webp)$/i.test(t));
  } catch { return []; }
}
