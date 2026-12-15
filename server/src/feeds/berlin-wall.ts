// The Berlin Wall: where it stood in 1989, and the places that remember it. Served at /api/feeds/berlin-wall.
//
// Course: the official dataset "Verlauf der Berliner Mauer, 1989" of the Geoportal Berlin (Senatsverwaltung für
// Stadtentwicklung, Bauen und Wohnen; traced from aerial photos of 25 April 1989 by the Forum für Geschichte und
// Gegenwart e.V.; licence dl-de/zero-2.0), WFS https://gdi.berlin.de/services/wfs/berlinermauer, four feature types:
//   a_grenzmauer        border wall ("Vorderlandmauer", ~160 km incl. the outer ring; 2 "Unterwassergrenze" pieces)
//   b_hinterlandmauer   inner wall / fence on the East side (~180 km)
//   c_politischegrenze  political border where it differed from the wall (~43 km, e.g. along the Spree)
//   d_grenzstreifen     the border strip ("death strip") polygons
// Memorials: OpenStreetMap (one Overpass query, ODbL): memorial sites, museums, watchtowers, remnants, steles and
// crosses for the people killed at the Wall, filtered to things about the Wall near its course. Headline sites get the
// lead paragraph of their Wikipedia article (English where an English article exists; CC BY-SA 4.0).
// Divided Berlin (`divided`, see _sectors.ts): the four sectors of 1945–1990 merged from the official ALKIS Ortsteile
// (Geoportal Berlin, dl-de/zero-2.0), the old boroughs, and the border crossings of 1961–1989 (positions: Wikidata,
// CC0; facts: Wikipedia, CC BY-SA 4.0).
// Everything is rebuilt weekly and cached (core/store.ts); the connector ticks every 6 h only to check the cache age.
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { DAY_MS, HOUR_MS, OVERPASS_URL, readCache, writeCache } from './_city.ts';
import { DIVIDED_WIKI, SECTOR_NOTES, buildCrossings, buildSectors, compareWithWall, crossingPositions, fetchOrtsteile, ortsteilLookup, type DividedData, type GeoJsonFC as OtFC } from './_sectors.ts';
import { PIECES_QUERY, addPiecePhotos, pickPieces, topUpPhotos, type OsmGeomEl, type WallPiece } from './_wall-pieces.ts';

const WFS = 'https://gdi.berlin.de/services/wfs/berlinermauer';
const CACHE = 'berlin-wall.json';
const MAX_AGE = 7 * DAY_MS;
/** Overpass bbox: the whole 1989 ring (the West Berlin border reaches a little beyond the city bbox in the west). */
const BB = { south: 52.33, west: 13.05, north: 52.69, east: 13.77 };

/** Flat [lon, lat, lon, lat, ...] (5 decimals ≈ 1 m). */
export type FlatLine = number[];

export type MemorialKind = 'site' | 'remnant' | 'tower' | 'victims' | 'memorial';

export interface WallMemorial {
  id: string; // OSM id: n123 / w45 / r6
  name: string;
  /** English name from OSM name:en, when different */
  nameEn: string | null;
  kind: MemorialKind;
  lon: number;
  lat: number;
  /** distance to the 1989 wall course, metres */
  dist: number;
  /** headline site (has a Wikipedia article or is a major museum/memorial) */
  major: boolean;
  inscription: string | null;
  extract: string | null; // Wikipedia lead paragraph
  wiki: string | null; // article URL
  website: string | null;
  openingHours: string | null;
}

export interface WallData {
  builtAt: number;
  osmBase: string | null;
  /** Border wall (Vorderlandmauer) pieces */
  wall: FlatLine[];
  /** Underwater border pieces (no wall stood there) */
  water: FlatLine[];
  /** Inner wall / fence (Hinterlandmauer) */
  inner: FlatLine[];
  /** Political border where it differed from the wall */
  border: FlatLine[];
  /** Border strip polygons: rings of flat coordinates */
  strip: FlatLine[][];
  stats: { wallKm: number; innerKm: number; borderKm: number };
  /** Wikipedia lead paragraph of "Berlin Wall" for the card of the line itself */
  about: { extract: string; url: string } | null;
  memorials: WallMemorial[];
  /** Divided Berlin: sectors, old boroughs, border crossings (null if their sources failed on the first build) */
  divided?: DividedData | null;
  /** Surviving pieces of the Wall (OSM), for the "Wall pieces" layer; null if Overpass failed on the first build */
  pieces?: { builtAt: number; osmBase: string | null; list: WallPiece[] } | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// geometry helpers

const R = 6371008.8;
const rad = Math.PI / 180;
export function distM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad);
  const y = (lat2 - lat1) * rad;
  return Math.hypot(x, y) * R;
}
export function lineKm(lines: FlatLine[]): number {
  let m = 0;
  for (const l of lines) for (let i = 2; i < l.length; i += 2) m += distM(l[i - 2], l[i - 1], l[i], l[i + 1]);
  return Math.round(m / 100) / 10;
}
/** Distance in metres from a point to the nearest segment of any of the lines (local equirectangular projection). */
export function distToLines(lon: number, lat: number, lines: FlatLine[]): number {
  const kx = Math.cos(lat * rad) * rad * R, ky = rad * R;
  let best = Infinity;
  for (const l of lines) {
    for (let i = 2; i < l.length; i += 2) {
      const ax = (l[i - 2] - lon) * kx, ay = (l[i - 1] - lat) * ky;
      const bx = (l[i] - lon) * kx, by = (l[i + 1] - lat) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
  }
  return best;
}
const flat = (coords: number[][]): FlatLine => coords.flatMap(([x, y]) => [+x.toFixed(5), +y.toFixed(5)]);

// ---------------------------------------------------------------------------------------------------------------------
// WFS (official course)

interface GeoJsonFC { features?: { properties?: Record<string, unknown>; geometry?: { type: string; coordinates: any } | null }[] }

async function wfs(type: string): Promise<GeoJsonFC> {
  const url = `${WFS}?service=WFS&version=2.0.0&request=GetFeature&typeNames=berlinermauer:${type}&outputFormat=application/json&srsName=EPSG:4326`;
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from gdi.berlin.de (${type})`);
  const j = (await res.json()) as GeoJsonFC;
  if (!Array.isArray(j.features) || !j.features.length) throw new Error(`gdi.berlin.de: no features in ${type}`);
  return j;
}

/** Lines of a feature collection (LineString / MultiLineString), optionally split by a property test. */
export function linesOf(fc: GeoJsonFC, keep: (p: Record<string, unknown>) => boolean = () => true): FlatLine[] {
  const out: FlatLine[] = [];
  for (const f of fc.features ?? []) {
    const g = f.geometry;
    if (!g || !keep(f.properties ?? {})) continue;
    if (g.type === 'LineString') out.push(flat(g.coordinates));
    else if (g.type === 'MultiLineString') for (const c of g.coordinates) out.push(flat(c));
  }
  return out.filter((l) => l.length >= 4);
}
export function polygonsOf(fc: GeoJsonFC): FlatLine[][] {
  const out: FlatLine[][] = [];
  for (const f of fc.features ?? []) {
    const g = f.geometry;
    if (!g) continue;
    if (g.type === 'Polygon') out.push(g.coordinates.map(flat));
    else if (g.type === 'MultiPolygon') for (const p of g.coordinates) out.push(p.map(flat));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// OSM memorials

const OSM_QUERY = `[out:json][timeout:120][bbox:${BB.south},${BB.west},${BB.north},${BB.east}];
(
  nwr["historic"]["memorial"!~"stolperstein|stolperschwelle"]["name"~"Mauer|Grenz|Wachturm|Checkpoint|Flucht|Tunnel 57|Litfin|Fechter|Gueffroy|Weiße Kreuze|Parlament der Bäume|Fenster des Gedenkens",i];
  nwr["historic"]["memorial"!~"stolperstein|stolperschwelle"]["inscription"~"Mauer|Grenze|Flucht",i];
  nwr["tourism"~"^(museum|attraction|gallery)$"]["name"~"Mauer|Wall|Checkpoint|East Side Gallery|Tränenpalast|Grenz|Notaufnahmelager",i];
  nwr["historic"="citywalls"]["name"~"Berliner Mauer|Hinterlandmauer|Grenzmauer",i];
  nwr["leisure"="park"]["name"="Mauerpark"];
  nwr["wikidata"~"^(Q95517|Q313746|Q68689|Q314446|Q382575|Q2052841|Q826369|Q639887|Q882022|Q110053526|Q1728467|Q15992093)$"];
);
out center tags;`;

interface OsmEl { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }

/** Wikidata ids of the headline places (always kept, always "major"). */
const HEADLINE = new Set(['Q95517', 'Q313746', 'Q68689', 'Q314446', 'Q382575', 'Q2052841', 'Q826369', 'Q639887', 'Q882022', 'Q110053526', 'Q1728467', 'Q15992093']);
/** Walls and things that are not the Berlin Wall (medieval city wall, customs wall, artworks named "walls"). */
const NOT_WALL = /akzise|stadtmauer|zollmauer|blutmauer|dinomauer|sitzmauer|mauerwerk|mauern\b|burgwall|grenzgraben|grenzstein|zufluchts|landesgrenze|gemarkungsgrenze/i;
const WALL_WORD = /mauer|\bwall\b|checkpoint|tränenpalast|east side gallery|notaufnahmelager|weiße kreuze|parlament der bäume/i;
const BORDER_WORD = /grenz|wachturm|flucht|tunnel|litfin|fechter|gueffroy|fenster des gedenkens/i;
const SKIP_TAGS = ['highway', 'public_transport', 'railway', 'shop'];

export function classify(t: Record<string, string>, isWay = false, headline = false): MemorialKind {
  const n = `${t.name ?? ''} ${t['name:en'] ?? ''}`;
  if (/wachturm|grenzturm|führungsstelle|bunker|watchtower/i.test(n)) return 'tower';
  if (t.memorial === 'cross' || /maueropfer|mauertote|todesopfer|opfer|erschossen|gedenkkreuz|weiße kreuze|gueffroy|fechter|litfin/i.test(n)
    || /erschossen|getötet|ums leben|tödlich|ertrunken/i.test(t.inscription ?? '')) return 'victims';
  if (headline) return 'site';
  if ((isWay && /^(berliner mauer|grenzmauer)$/i.test(t.name ?? '')) || t.historic === 'citywalls' || t.memorial === 'wall' || /reste?\b|reststück|erhalten|mauerstück|stücke? der (berliner )?mauer|segment|hinterlandmauer/i.test(n)) return 'remnant';
  if (t.tourism === 'museum' || t.tourism === 'gallery' || t.tourism === 'attraction' || t.historic === 'monument' || t.leisure === 'park' || /gedenkstätte|checkpoint|east side|tränenpalast|panorama/i.test(n)) return 'site';
  return 'memorial';
}

/** Choose and normalise memorials from Overpass elements. `course` = wall + inner wall + political border lines. */
export function pickMemorials(els: OsmEl[], course: FlatLine[]): Omit<WallMemorial, 'extract' | 'wiki'>[] {
  const out: (Omit<WallMemorial, 'extract' | 'wiki'> & { score: number })[] = [];
  for (const e of els) {
    const t = e.tags;
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (!t || typeof lat !== 'number' || typeof lon !== 'number') continue;
    if (SKIP_TAGS.some((k) => t[k]) || (t.amenity && t.amenity !== 'place_of_worship')) continue;
    if (t.memorial === 'stolperstein' || t.memorial === 'stolperschwelle') continue;
    const name = t.name ?? '';
    const insc = (t.inscription ?? '').replace(/\s+/g, ' ').trim();
    const headline = HEADLINE.has(t.wikidata ?? '');
    const text = `${name} ${insc}`;
    if (!headline) {
      if (NOT_WALL.test(name)) continue;
      const wallWord = WALL_WORD.test(name);
      const borderWord = BORDER_WORD.test(name);
      // inscription-only matches: must mention the wall/border or a year of the Wall era ("auf der Flucht erschossen" was
      // also a Nazi-era euphemism, e.g. John Schehr 1934)
      const inscOk = !!insc && (/mauer|grenz/i.test(insc) || /19(6[1-9]|7\d|8\d)/.test(insc));
      if (!wallWord && !borderWord && !inscOk) continue;
      if (/\bflucht/i.test(text) && !/mauer|grenz|19(6[1-9]|7\d|8\d)/i.test(text)) continue;
    }
    const dist = Math.round(distToLines(lon, lat, course));
    // generic border words only right at the course; explicit Wall names a little further (museums, pieces in parks)
    const maxDist = headline ? 3000 : WALL_WORD.test(name) ? 1500 : 400;
    if (dist > maxDist) continue;
    const kind = classify(t, e.type === 'way', headline);
    const major = headline || !!t.wikipedia || (kind === 'site' && !!t.wikidata);
    const displayName = name || (insc ? insc.slice(0, 60) + (insc.length > 60 ? '…' : '') : kind === 'victims' ? 'Memorial to those killed at the Wall' : 'Berlin Wall memorial');
    out.push({
      id: `${e.type[0]}${e.id}`, name: displayName, nameEn: t['name:en'] && t['name:en'] !== displayName ? t['name:en'] : null, kind, lon: +lon.toFixed(6), lat: +lat.toFixed(6), dist, major,
      inscription: insc ? (insc.length > 600 ? insc.slice(0, 599) + '…' : insc) : null,
      website: t.website ?? t['contact:website'] ?? null,
      openingHours: t.opening_hours ?? null,
      score: (headline ? 100 : 0) + (t.wikipedia ? 20 : 0) + (t.wikidata ? 5 : 0) + Object.keys(t).length / 10,
      // keep the wikipedia tag for the summary lookup (dropped from the output below)
      ...(t.wikipedia ? { _wp: t.wikipedia } : {}),
    } as any);
  }
  // de-duplicate: the same name within 150 m (a museum and its building, the info office of a site), best first
  out.sort((a, b) => b.score - a.score);
  const kept: typeof out = [];
  for (const m of out) {
    if (kept.some((k) => k.name.toLowerCase() === m.name.toLowerCase() && distM(k.lon, k.lat, m.lon, m.lat) < 150)) continue;
    kept.push(m);
  }
  return kept.map(({ score: _s, ...m }) => m);
}

// ---------------------------------------------------------------------------------------------------------------------
// Wikipedia (lead paragraphs, English when an English article exists)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function wikiJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** "de:Gedenkstätte Berliner Mauer" → English summary if there is an English article, else the German one. */
export async function wikiSummary(tag: string): Promise<{ extract: string; url: string } | null> {
  const m = /^([a-z]{2,3}):(.+)$/.exec(tag.trim());
  if (!m) return null;
  let [, lang, title] = m;
  title = title.split('#')[0];
  if (lang !== 'en') {
    const ll = await wikiJson(`https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=langlinks&lllang=en&titles=${encodeURIComponent(title)}`);
    const en = ll?.query?.pages?.[0]?.langlinks?.[0]?.title;
    if (en) { lang = 'en'; title = en; }
  }
  if (lang !== 'en' && lang !== 'de') return null;
  const j = await wikiJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`);
  const ex = String(j?.extract ?? '').replace(/\s+/g, ' ').trim();
  if (!ex) return null;
  return { extract: ex.length > 900 ? ex.slice(0, 899).replace(/\s+\S*$/, '') + '…' : ex, url: j?.content_urls?.desktop?.page ?? `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}` };
}

// ---------------------------------------------------------------------------------------------------------------------
// build

async function overpass<T = OsmEl>(query = OSM_QUERY): Promise<{ els: T[]; osmBase: string | null }> {
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(query),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(OVERPASS_URL).host}`);
  const j = (await res.json()) as { osm3s?: { timestamp_osm_base?: string }; elements?: T[]; remark?: string };
  if (!Array.isArray(j.elements)) throw new Error('Overpass: no elements');
  if (j.remark && /error|timed out|runtime/i.test(j.remark)) throw new Error(`Overpass: ${j.remark.slice(0, 160)}`);
  return { els: j.elements, osmBase: j.osm3s?.timestamp_osm_base ?? null };
}

let mem: WallData | null = null;

export async function buildWall(prev: WallData | null = mem): Promise<WallData> {
  const [a, b, c, d] = await Promise.all(['a_grenzmauer', 'b_hinterlandmauer', 'c_politischegrenze', 'd_grenzstreifen'].map(wfs));
  const isWater = (p: Record<string, unknown>) => /unterwasser/i.test(String(p.objekt ?? ''));
  const wall = linesOf(a, (p) => !isWater(p));
  const water = linesOf(a, isWater);
  const inner = linesOf(b);
  const border = linesOf(c);
  const strip = polygonsOf(d);
  if (wall.length < 50) throw new Error(`gdi.berlin.de: only ${wall.length} wall lines`);

  // memorials: keep last week's if Overpass fails
  let memorials: WallMemorial[] = prev?.memorials ?? [];
  let osmBase = prev?.osmBase ?? null;
  try {
    const o = await overpass();
    osmBase = o.osmBase;
    const picked = pickMemorials(o.els, [...wall, ...water, ...border]);
    const old = new Map((prev?.memorials ?? []).map((m) => [m.id, m]));
    memorials = [];
    let fails = 0;
    for (const p of picked) {
      const wp = (p as any)._wp as string | undefined;
      delete (p as any)._wp;
      let extract: string | null = null, wiki: string | null = null;
      if (wp) {
        try {
          const s = await wikiSummary(wp);
          if (s) { extract = s.extract; wiki = s.url; }
        } catch {
          fails++;
          extract = old.get(p.id)?.extract ?? null;
          wiki = old.get(p.id)?.wiki ?? null;
        }
        await sleep(150);
      }
      memorials.push({ ...p, extract, wiki });
    }
    console.log(`[berlin-wall] ${memorials.length} memorials from ${o.els.length} OSM elements, ${memorials.filter((m) => m.extract).length} Wikipedia extracts (${fails} failed)`);
  } catch (e) {
    console.warn(`[berlin-wall] Overpass failed (${e instanceof Error ? e.message : e}), keeping ${memorials.length} memorials`);
  }
  let about = prev?.about ?? null;
  try { about = (await wikiSummary('en:Berlin Wall')) ?? about; } catch { /* keep */ }
  // pieces of the wall tagged with the generic article would all repeat the same text: the line's own card has it
  for (const m of memorials) if (about && m.wiki === about.url) { m.extract = null; m.wiki = null; }
  const course = [...wall, ...water, ...border];
  let ortsteile: OtFC | null = null;
  try { ortsteile = await fetchOrtsteile(); } catch (e) { console.warn(`[berlin-wall] Ortsteile failed (${e instanceof Error ? e.message : e})`); }
  const divided = await buildDivided(course, prev?.divided ?? null, ortsteile);
  const pieces = await buildPieces({ course, wall: [...wall, ...water], inner, ortsteile, memorials }, prev?.pieces ?? null);
  return {
    builtAt: Date.now(), osmBase, wall, water, inner, border, strip,
    stats: { wallKm: lineKm(wall), innerKm: lineKm(inner), borderKm: lineKm(border) },
    about, memorials, divided, pieces,
  };
}

/** Surviving pieces from OSM (second Overpass query); keeps the previous list if Overpass fails. */
export async function buildPieces(c: { course: FlatLine[]; wall: FlatLine[]; inner: FlatLine[]; ortsteile: OtFC | null; memorials: WallMemorial[] }, prev: WallData['pieces']): Promise<WallData['pieces']> {
  try {
    const o = await overpass<OsmGeomEl>(PIECES_QUERY(BB));
    const area = c.ortsteile ? ortsteilLookup(c.ortsteile) : () => null;
    const sites = c.memorials.filter((m) => m.major).map((m) => ({ name: m.nameEn ?? m.name, lon: m.lon, lat: m.lat }));
    const extra = c.memorials.filter((m) => m.kind === 'tower' || m.kind === 'remnant').map((m) => ({ id: m.id, name: m.nameEn ?? m.name, lon: m.lon, lat: m.lat, tower: m.kind === 'tower' }));
    const picked = pickPieces(o.els, { course: c.course, wall: c.wall, inner: c.inner, area, sites, extra });
    const list = await addPiecePhotos(picked, new Map((prev?.list ?? []).map((p) => [p.id, p])));
    console.log(`[berlin-wall] ${list.length} surviving pieces from ${o.els.length} OSM elements (${list.filter((p) => p.photo).length} with photos)`);
    return { builtAt: Date.now(), osmBase: o.osmBase, list };
  } catch (e) {
    console.warn(`[berlin-wall] pieces failed (${e instanceof Error ? e.message : e})${prev ? ', keeping the previous list' : ''}`);
    return prev;
  }
}

/** Sectors (official Ortsteile), crossings (Wikidata positions) and their Wikipedia leads; each part falls back to the
 *  previous build when its source fails. */
export async function buildDivided(course: FlatLine[], prev: DividedData | null, ortsteile: OtFC | null): Promise<DividedData | null> {
  let parts: Pick<DividedData, 'sectors' | 'districts' | 'check' | 'source'> | null = prev;
  try {
    const fc = ortsteile ?? await fetchOrtsteile();
    const { sectors, districts } = buildSectors(fc);
    const check = compareWithWall(sectors, course);
    parts = { sectors, districts, check, source: { ortsteile: fc.features?.length ?? 0, builtAt: Date.now() } };
    console.log(`[berlin-wall] sectors from ${parts.source.ortsteile} Ortsteile: ${sectors.map((s) => `${s.id} ${s.km2} km²`).join(', ')}; West boundary vs 1989 border: median ${check.medianM} m, p95 ${check.p95M} m, ${check.within100} % within 100 m`);
  } catch (e) {
    console.warn(`[berlin-wall] sectors failed (${e instanceof Error ? e.message : e})${prev ? ', keeping the previous build' : ''}`);
  }
  if (!parts) return null;
  const about: DividedData['about'] = { ...(prev?.about ?? {}) };
  for (const tag of DIVIDED_WIKI) {
    try { const s = await wikiSummary(tag); if (s) about[tag] = s; } catch { /* keep the previous text */ }
    await sleep(150);
  }
  let crossings = prev?.crossings ?? [];
  try {
    const pos = await crossingPositions();
    const wiki = new Map(Object.entries(about));
    const c = buildCrossings(pos, course, wiki);
    if (c.length >= 8) crossings = c;
    else console.warn(`[berlin-wall] only ${c.length} crossings with positions, keeping ${crossings.length}`);
  } catch (e) {
    console.warn(`[berlin-wall] Wikidata failed (${e instanceof Error ? e.message : e}), keeping ${crossings.length} crossings`);
  }
  return { ...parts, crossings, notes: SECTOR_NOTES, about };
}

export async function fetchWall(): Promise<WallData> {
  if (!mem) mem = readCache<WallData>(CACHE)?.data ?? null;
  // builds from before the Divided Berlin view lack `divided`: rebuild those once
  if (mem && Date.now() - mem.builtAt < MAX_AGE && mem.divided !== undefined && mem.pieces !== undefined) {
    // between rebuilds: look for photos of pieces that have none (a few lookups each run, see topUpPhotos)
    if (mem.pieces?.list?.length) { try { if (await topUpPhotos(mem.pieces.list)) { mem = { ...mem }; writeCache(CACHE, mem, mem.builtAt); } } catch { /* photos are optional */ } }
    return mem;
  }
  try {
    mem = await buildWall(mem);
    writeCache(CACHE, mem, mem.builtAt);
  } catch (e) {
    if (!mem) throw e;
    console.warn(`[berlin-wall] rebuild failed, keeping the build from ${new Date(mem.builtAt).toISOString()}: ${e instanceof Error ? e.message : e}`);
  }
  return mem;
}

const berlinWall: Connector<WallData> = {
  id: 'berlin-wall',
  intervalMs: 6 * HOUR_MS, // checks the weekly cache; upstream is only queried when the build is 7 days old
  attribution: 'Berlin Wall course 1989 and Ortsteile (sectors): Geoportal Berlin / Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen, Forum für Geschichte und Gegenwart e.V. (dl-de/zero-2.0); crossings: Wikidata (CC0), Wikipedia (CC BY-SA 4.0)',
  fetch: fetchWall,
};

export default berlinWall;
