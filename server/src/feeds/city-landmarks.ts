// Landmarks: ~200 notable places in Berlin from Wikidata (CC0), ranked by prominence (number of Wikipedia language
// editions = sitelinks), each with the lead paragraph of its Wikipedia article (REST summary API, CC BY-SA 4.0).
// Served at /api/feeds/wikidata-landmarks. Rebuilt weekly and cached via core/store.ts; Wikimedia etiquette: descriptive
// User-Agent with the repo URL (USER_AGENT), one SPARQL query per week, Wikipedia summaries fetched two at a time.
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { DAY_MS, HOUR_MS, inBBox, readCache, writeCache } from './_city.ts';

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
}

export interface LandmarksData { builtAt: number; landmarks: Landmark[] }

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

async function sparql(): Promise<Binding[]> {
  const res = await fetch(`${SPARQL}?query=${encodeURIComponent(QUERY)}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/sparql-results+json' },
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
  return { builtAt: Date.now(), landmarks };
}

export async function fetchLandmarks(): Promise<LandmarksData> {
  if (!mem) mem = readCache<LandmarksData>(CACHE)?.data ?? null;
  if (mem && Date.now() - mem.builtAt < MAX_AGE) return mem;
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
