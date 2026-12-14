// Landmarks: ~200 notable places in Berlin from Wikidata (CC0), ranked by prominence (number of Wikipedia language
// editions = sitelinks), each with the lead paragraph of its Wikipedia article (REST summary API, CC BY-SA 4.0).
// Served at /api/feeds/wikidata-landmarks. Rebuilt weekly and cached via core/store.ts; Wikimedia etiquette: descriptive
// User-Agent with the repo URL (USER_AGENT), one SPARQL query per week, Wikipedia summaries fetched two at a time.
// Photos: each landmark's main image (Wikidata P18) with licence and author from the Commons API (_commons.ts), freely
// licensed files only; one more SPARQL query + ~4 Commons requests (50 files each) per week.
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { DAY_MS, HOUR_MS, inBBox, readCache, writeCache } from './_city.ts';
import { commonsPhotos, fileFromP18, type CommonsPhoto } from './_commons.ts';

const SPARQL = 'https://query.wikidata.org/sparql';
const CACHE = 'city-landmarks.json';
const MAX_AGE = 7 * DAY_MS;
const LIMIT = 200;

export type LandmarkKind = 'museum' | 'church' | 'memorial' | 'park' | 'square' | 'venue' | 'bridge' | 'building';

export interface Landmark {
  id: string; // Wikidata Q-id
  name: string;
  lon: number;
  lat: number;
  sitelinks: number;
  kind: LandmarkKind;
  description: string | null; // short Wikidata/Wikipedia description
  extract: string | null; // Wikipedia lead paragraph (plain text)
  wiki: string | null; // article URL
  lang: 'en' | 'de' | null;
  photo?: CommonsPhoto | null; // main image (Wikidata P18) if freely licensed
  website?: string | null; // official website (Wikidata P856)
}

/** photosAt: when the photo pass last ran (absent in caches from before photos existed → run it once). */
export interface LandmarksData { builtAt: number; landmarks: Landmark[]; photosAt?: number }

// Notable kinds of place (P31/P279* roots) → our kind. First match in this order wins.
const ROOTS: [string, LandmarkKind][] = [
  ['Q33506', 'museum'], // museum
  ['Q24398318', 'church'], // religious building
  ['Q1370598', 'church'], // place of worship
  ['Q43501', 'park'], // zoo
  ['Q22698', 'park'], // park
  ['Q174782', 'square'], // square
  ['Q79007', 'square'], // street
  ['Q483110', 'venue'], // stadium
  ['Q12280', 'bridge'], // bridge
  ['Q41176', 'building'], // building
  ['Q4989906', 'memorial'], // monument
  ['Q570116', 'building'], // tourist attraction
  ['Q2319498', 'building'], // landmark
  ['Q811979', 'building'], // architectural structure
];

// Instance-of classes we leave out: stations, airports, roads, canals, tunnels (single points on long objects / transit
// infrastructure already drawn by the transit layer).
const EXCLUDE = new Set([
  'Q55488', 'Q928830', 'Q55491', 'Q55490', 'Q55485', 'Q55484', 'Q18543139', 'Q22808403', 'Q22808404', 'Q12819564', 'Q4663385',
  'Q1793804', 'Q1406904', 'Q1147171', 'Q11670533', 'Q110977120', 'Q98280550', 'Q60982053', 'Q1248784', 'Q644371',
  'Q94993988', 'Q21836433', 'Q136310637', 'Q34442', 'Q12284', 'Q44377', 'Q505774', 'Q1635663',
]);

const QUERY = `SELECT ?item ?itemLabel ?itemDescription ?coord ?sitelinks ?en ?de
  (GROUP_CONCAT(DISTINCT STRAFTER(STR(?root), "entity/"); separator=",") AS ?roots)
  (GROUP_CONCAT(DISTINCT STRAFTER(STR(?t), "entity/"); separator=",") AS ?types) WHERE {
  SERVICE wikibase:box {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerSouthWest "Point(13.08 52.34)"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(13.76 52.68)"^^geo:wktLiteral .
  }
  ?item wikibase:sitelinks ?sitelinks .
  FILTER(?sitelinks >= 12)
  FILTER NOT EXISTS { ?item wdt:P576 [] }
  ?item wdt:P31 ?t .
  VALUES ?root { ${ROOTS.map(([q]) => 'wd:' + q).join(' ')} }
  ?t wdt:P279* ?root .
  OPTIONAL { ?en schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> . }
  OPTIONAL { ?de schema:about ?item ; schema:isPartOf <https://de.wikipedia.org/> . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,de". }
}
GROUP BY ?item ?itemLabel ?itemDescription ?coord ?sitelinks ?en ?de
ORDER BY DESC(?sitelinks)`;

type Binding = Record<string, { value: string } | undefined>;

async function sparql(query = QUERY): Promise<Binding[]> {
  const res = await fetch(SPARQL, {
    method: 'POST',
    headers: { 'user-agent': USER_AGENT, accept: 'application/sparql-results+json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ query }),
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from query.wikidata.org`);
  const j = (await res.json()) as { results?: { bindings?: Binding[] } };
  if (!j.results?.bindings) throw new Error('Wikidata: no results');
  return j.results.bindings;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function summary(articleUrl: string): Promise<{ extract: string | null; description: string | null; url: string } | null> {
  const u = new URL(articleUrl);
  const title = encodeURIComponent(decodeURIComponent(u.pathname.replace(/^\/wiki\//, '')));
  const res = await fetch(`${u.origin}/api/rest_v1/page/summary/${title}?redirect=true`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${u.host}`);
  const j = (await res.json()) as { extract?: string; description?: string; content_urls?: { desktop?: { page?: string } } };
  const ex = (j.extract ?? '').replace(/\s+/g, ' ').trim();
  return { extract: ex ? (ex.length > 1100 ? ex.slice(0, 1099).replace(/\s+\S*$/, '') + '…' : ex) : null, description: j.description ?? null, url: j.content_urls?.desktop?.page ?? articleUrl };
}

export function pickLandmarks(rows: Binding[]): Omit<Landmark, 'extract'>[] {
  const out: Omit<Landmark, 'extract'>[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const id = r.item?.value.split('/').pop() ?? '';
    if (!id || seen.has(id)) continue;
    const types = (r.types?.value ?? '').split(',').filter(Boolean);
    const name = r.itemLabel?.value ?? '';
    if (!name || /^Q\d+$/.test(name) || types.some((t) => EXCLUDE.has(t)) || /\b(station|bahnhof|airport|flughafen)\b/i.test(name)) continue;
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(r.coord?.value ?? '');
    if (!m) continue;
    const lon = +m[1], lat = +m[2];
    if (!inBBox(lon, lat)) continue;
    const roots = new Set((r.roots?.value ?? '').split(','));
    const kind = ROOTS.find(([q]) => roots.has(q))?.[1] ?? 'building';
    seen.add(id);
    out.push({
      id, name, lon: +lon.toFixed(6), lat: +lat.toFixed(6), sitelinks: +(r.sitelinks?.value ?? 0), kind,
      description: r.itemDescription?.value ?? null,
      wiki: r.en?.value ?? r.de?.value ?? null,
      lang: r.en ? 'en' : r.de ? 'de' : null,
    });
  }
  return out.sort((a, b) => b.sitelinks - a.sitelinks).slice(0, LIMIT);
}

/** Main image (P18) and official website (P856) of the picked landmarks: one small SPARQL query. */
export const extrasQuery = (ids: string[]) => `SELECT ?item (SAMPLE(?img) AS ?image) (SAMPLE(?web) AS ?website) WHERE {
  VALUES ?item { ${ids.map((id) => 'wd:' + id).join(' ')} }
  OPTIONAL { ?item wdt:P18 ?img . }
  OPTIONAL { ?item wdt:P856 ?web . }
} GROUP BY ?item`;

/** Add photo + website to each landmark. Keeps last week's photo for a landmark whose lookup failed. */
export async function addPhotos(ls: Landmark[], old: Map<string, Landmark>): Promise<Landmark[]> {
  const rows = await sparql(extrasQuery(ls.map((l) => l.id)));
  const file = new Map<string, string>(), web = new Map<string, string>();
  for (const r of rows) {
    const id = r.item?.value.split('/').pop() ?? '';
    const f = r.image?.value ? fileFromP18(r.image.value) : null;
    if (f) file.set(id, f);
    const w = r.website?.value;
    if (w && /^https?:\/\//.test(w)) web.set(id, w);
  }
  const { photos, requests, failed } = await commonsPhotos([...file.values()]);
  const out = ls.map((l) => {
    const f = file.get(l.id);
    const photo = f ? (photos.has(f) ? photos.get(f)! : old.get(l.id)?.photo ?? null) : null;
    return { ...l, photo, website: web.get(l.id) ?? null };
  });
  const n = out.filter((l) => l.photo).length;
  console.log(`[wikidata-landmarks] photos: ${file.size} with P18, ${n} freely licensed (${requests} Commons requests, ${failed} failed)`);
  if (file.size && !photos.size) throw new Error('Commons: no image info');
  return out;
}

let mem: LandmarksData | null = null;

async function build(): Promise<LandmarksData> {
  let rows: Binding[];
  try { rows = await sparql(); } catch (e) {
    console.warn(`[wikidata-landmarks] SPARQL failed (${e instanceof Error ? e.message : e}), retrying once in 30 s`);
    await sleep(30_000);
    rows = await sparql();
  }
  const picked = pickLandmarks(rows);
  const old = new Map((mem?.landmarks ?? []).map((l) => [l.id, l]));
  const landmarks: Landmark[] = [];
  let i = 0, fails = 0;
  const worker = async () => {
    while (i < picked.length) {
      const p = picked[i++];
      let extract: string | null = null, description = p.description, wiki = p.wiki;
      if (p.wiki) {
        try {
          const s = await summary(p.wiki);
          if (s) { extract = s.extract; description = s.description ?? description; wiki = s.url; }
        } catch (e) {
          fails++;
          extract = old.get(p.id)?.extract ?? null; // keep last week's text if Wikipedia hiccups
        }
        await sleep(150);
      }
      landmarks.push({ ...p, extract, description, wiki });
    }
  };
  await Promise.all([worker(), worker()]);
  landmarks.sort((a, b) => b.sitelinks - a.sitelinks);
  console.log(`[wikidata-landmarks] ${landmarks.length} landmarks from ${rows.length} rows, ${landmarks.filter((l) => l.extract).length} Wikipedia extracts (${fails} failed)`);
  try {
    return { builtAt: Date.now(), landmarks: await addPhotos(landmarks, old), photosAt: Date.now() };
  } catch (e) {
    // photos are a nice-to-have: keep last week's and try again at the next check (photosAt stays unset)
    console.warn(`[wikidata-landmarks] photos failed (${e instanceof Error ? e.message : e})`);
    return { builtAt: Date.now(), landmarks: landmarks.map((l) => ({ ...l, photo: old.get(l.id)?.photo ?? null, website: old.get(l.id)?.website ?? null })) };
  }
}

let photoTry = 0;

export async function fetchLandmarks(): Promise<LandmarksData> {
  if (!mem) mem = readCache<LandmarksData>(CACHE)?.data ?? null;
  if (mem && Date.now() - mem.builtAt < MAX_AGE) {
    // a fresh build without photos (cache from before photos existed, or the Commons pass failed): add them, at most
    // once every 6 hours
    if (!mem.photosAt && Date.now() - photoTry > 6 * HOUR_MS - 60_000) {
      photoTry = Date.now();
      try {
        const cur: LandmarksData = mem;
        mem = { ...cur, landmarks: await addPhotos(cur.landmarks, new Map(cur.landmarks.map((l) => [l.id, l]))), photosAt: Date.now() };
        writeCache(CACHE, mem, mem.builtAt);
      } catch (e) {
        console.warn(`[wikidata-landmarks] photos failed (${e instanceof Error ? e.message : e})`);
      }
    }
    return mem;
  }
  try {
    mem = await build();
    writeCache(CACHE, mem, mem.builtAt);
  } catch (e) {
    if (!mem) throw e;
    console.warn(`[wikidata-landmarks] rebuild failed, keeping the build from ${new Date(mem.builtAt).toISOString()}`);
  }
  return mem;
}

const landmarks: Connector<LandmarksData> = {
  id: 'wikidata-landmarks',
  intervalMs: 6 * HOUR_MS, // checks the weekly cache; upstream is only queried when the build is 7 days old
  attribution: 'Landmarks: Wikidata (CC0); descriptions: Wikipedia (CC BY-SA 4.0)',
  fetch: fetchLandmarks,
};

export default landmarks;
