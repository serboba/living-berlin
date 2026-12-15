// Surviving pieces of the Berlin Wall (stretches still standing, relocated segments, watchtowers), from OpenStreetMap
// (one Overpass query, ODbL), for the "Wall pieces" layer and its walk planner. A helper of the berlin-wall connector.
//
// OSM tagging is uneven: original stretches are mostly `barrier=wall` with wikidata=Q5086 (the Berlin Wall), a name
// "Berliner Mauer"/"Hinterlandmauer" or a description "erhaltener Abschnitt der Berliner Mauer"; segments put up
// elsewhere are `historic=memorial` points ("Mauersegment", "Mauerstück", "Reste der Berliner Mauer"). We keep things
// whose own tags say they are the Wall (or a watchtower), drop course markings in the pavement ("Former course of the
// Berlin wall"), other walls (medieval/customs/cemetery walls) and info boards, and classify by distance to the
// official 1989 course: on the border wall line = original stretch, on the inner-wall line = hinterland wall, away from
// both = relocated segment. Lines of the same kind within 30 m are one piece. Photos: Wikimedia Commons (from the
// OSM wikimedia_commons/image tags or the item's Wikidata P18) via _commons.ts.
import { USER_AGENT } from '../core/connector.ts';
import { commonsPhotos, fileFromP18, nearbyFiles, type CommonsPhoto } from './_commons.ts';

export type PieceKind = 'original' | 'hinterland' | 'segment' | 'tower';

export interface WallPiece {
  id: string; // first OSM id, e.g. w448172800
  osm: string[]; // all OSM ids in the piece
  name: string;
  kind: PieceKind;
  /** paths (flat lon/lat) for stretches; empty for points */
  paths: number[][];
  lon: number; // anchor (middle of the longest path, or the point)
  lat: number;
  /** metres of wall in the OSM geometry (0 for points) */
  lengthM: number;
  heightM: number | null;
  /** distance to the 1989 course (m) */
  dist: number;
  /** locality (ALKIS Ortsteil) it stands in */
  area: string | null;
  /** nearest headline memorial site within 400 m */
  near: string | null;
  description: string | null;
  /** OSM marks it as painted: a tourism=artwork node (artwork_type mural/graffiti/street_art) within 15 m (the East
   *  Side Gallery's pictures are mapped like that), or its own tags say mural / graffiti / gallery */
  mural: boolean;
  photo: CommonsPhoto | null;
}

export const PIECES_QUERY = (bb: { south: number; west: number; north: number; east: number }) => `[out:json][timeout:180][bbox:${bb.south},${bb.west},${bb.north},${bb.east}];
(
 way["barrier"="wall"]["name"~"Mauer|Hinterland|Wall",i];
 way["barrier"="wall"]["description"~"Mauer|Hinterland|Wall",i];
 way["wikidata"="Q5086"];
 way["historic"]["barrier"="wall"];
 nwr["historic"]["description"~"Segment|Mauerstück|Reste der Berliner Mauer|Teil der Berliner Mauer|Mauerreste|Mauersegment|Originalteil|Berlin Wall",i];
 nwr["name"~"Mauersegment|Mauerstück|Mauerteil|Mauerreste|Reste der Berliner Mauer|Teil der Berliner Mauer|Stück der Berliner Mauer|Stücke der Berliner Mauer|Mauerelement|Reststück|Segment",i];
 nwr["name"~"Wachturm|Grenzturm|Beobachtungsturm|Führungsstelle|Grenzwachturm",i];
 nwr["historic"]["description"~"Wachturm|Beobachtungsturm|Grenzturm",i];
 nwr["memorial"="wall"];
);
out geom tags;
node["tourism"="artwork"]["artwork_type"~"mural|graffiti|street_art",i];
out;`;

export interface OsmGeomEl {
  type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number };
  geometry?: ({ lat: number; lon: number } | null)[]; tags?: Record<string, string>;
}

const WALL_TEXT = /berliner mauer|hinterland|mauerreste?\b|mauersegment|mauerstück|mauerteil|stücke? (der )?berliner mauer|originalteile? der berliner mauer|berlin wall|erhaltener (abschnitt|teil)|\bsegment/i;
const TOWER_TEXT = /wachturm|grenzturm|beobachtungsturm|\bbt ?9\b|führungsstelle/i;
const NOT_PIECE = /former course|verlauf der berliner mauer|symbolisch|fundament|legale graffiti|feuerwachturm|wasserturm|stadtmauer|akzise|zollmauer/i;
const RELOCATED_TEXT = /nicht an (seinem|ihrem|dem) original|not at its original|aufgestellt|versetzt|geschenk/i;
const GENERIC_NAME = /^(berliner mauer|hinterlandmauer|(berliner )?mauerreste|reste der berliner mauer|erhaltener teil der berliner mauer|mauerstück|stücke der berliner mauer|1 stück berliner mauer|reststück der berliner mauer|wachturm|mauersegment|grenzturm|berlin wall|piece of the berlin wall|pieces of the berlin wall|remains of the berlin wall)$/i;

const R = 6371008.8;
const rad = Math.PI / 180;
const KX = Math.cos(52.5 * rad) * rad * R, KY = rad * R;
const dm = (x1: number, y1: number, x2: number, y2: number) => Math.hypot((x2 - x1) * KX, (y2 - y1) * KY);
function distToLines(lon: number, lat: number, lines: number[][]): number {
  let best = Infinity;
  for (const l of lines) {
    for (let i = 2; i < l.length; i += 2) {
      const ax = (l[i - 2] - lon) * KX, ay = (l[i - 1] - lat) * KY, bx = (l[i] - lon) * KX, by = (l[i + 1] - lat) * KY;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}
/** Wall length of a path: half the perimeter for a wall drawn as a thin closed area. */
const wallLen = (p: number[]) => ((p as any)._area ? pathLen(p) / 2 : pathLen(p));
const pathLen = (p: number[]) => { let m = 0; for (let i = 2; i < p.length; i += 2) m += dm(p[i - 2], p[i - 1], p[i], p[i + 1]); return m; };
/** Mean distance of a path's vertices to the lines. */
const meanDist = (p: number[], lines: number[][]) => { let s = 0; for (let i = 0; i < p.length; i += 2) s += distToLines(p[i], p[i + 1], lines); return s / (p.length / 2); };

/** Is this OSM element a piece of the Wall (or a watchtower), by its own tags? */
export function isPiece(t: Record<string, string>): 'wall' | 'tower' | null {
  const text = `${t.name ?? ''} | ${t.description ?? ''} | ${t.inscription ?? ''}`;
  if (NOT_PIECE.test(text) || t.man_made === 'water_tower') return null;
  // mapped where the Wall stood but is gone (OSM lifecycle prefixes: demolished:barrier=wall etc.)
  if (Object.keys(t).some((k) => /^(demolished|abandoned|removed|razed|destroyed|was):/.test(k))) return null;
  if (t.tourism === 'information' || t.historic === 'archaeological_site' || t.highway || t.railway || t.public_transport) return null;
  if (t.memorial === 'stolperstein' || t.memorial === 'plaque') return null;
  if (TOWER_TEXT.test(`${t.name ?? ''} ${t.description ?? ''}`)) return 'tower';
  if (t.wikidata === 'Q5086' || WALL_TEXT.test(text)) return 'wall';
  return null;
}

export interface Context {
  /** border wall + water border + political border */
  course: number[][];
  /** border wall lines only */
  wall: number[][];
  /** inner wall lines */
  inner: number[][];
  /** Ortsteil lookup */
  area: (lon: number, lat: number) => string | null;
  /** headline memorial sites (name, position) */
  sites: { name: string; lon: number; lat: number }[];
  /** extra points from the memorial list (remnants, watchtowers the piece query missed) */
  extra?: { id: string; name: string; lon: number; lat: number; tower: boolean }[];
}

interface Raw { ids: string[]; kind: PieceKind; paths: number[][]; pts: [number, number][]; tags: Record<string, string>[] }

export function pickPieces(els: OsmGeomEl[], ctx: Context): Omit<WallPiece, 'photo'>[] {
  const lines: Raw[] = [], points: Raw[] = [];
  // painted artworks mapped as points along a wall (each picture of the East Side Gallery is such a node)
  const art: number[] = [];
  for (const e of els) if (e.type === 'node' && e.lat != null && e.lon != null && isArtwork(e.tags ?? {})) art.push(e.lon, e.lat);
  for (const e of els) {
    const t = e.tags ?? {};
    // an artwork is a piece only when it is painted ON Wall elements (not a mural that depicts the Wall)
    if (isArtwork(t) && !(isPiece(t) && (/concrete|beton/i.test(t.material ?? '') || /teile? der berliner mauer|mauersegment|mauerst(ü|ue)ck|mauerteil|wall segment|piece of the berlin wall/i.test(`${t.name ?? ''} ${t.description ?? ''} ${t['description:en'] ?? ''}`)))) continue;
    const what = isPiece(t);
    if (!what) continue;
    const id = `${e.type[0]}${e.id}`;
    const geom = (e.geometry ?? []).filter((g): g is { lat: number; lon: number } => !!g);
    if (e.type === 'way' && geom.length >= 2 && what === 'wall' && !t.building) {
      const p = geom.flatMap((g) => [+g.lon.toFixed(6), +g.lat.toFixed(6)]);
      // a closed way is either a wall drawn as a thin area (East Side Gallery, Mauerpark) or a site boundary: keep it
      // only when it is thin (mean width = 2·area/perimeter under 4 m)
      const closed = p.length >= 8 && p[0] === p[p.length - 2] && p[1] === p[p.length - 1];
      if (closed) {
        let a = 0;
        for (let i = 2; i < p.length; i += 2) a += (p[i - 2] * KX) * (p[i + 1] * KY) - (p[i] * KX) * (p[i - 1] * KY);
        if ((2 * Math.abs(a / 2)) / pathLen(p) > 4) continue;
        (p as any)._area = true;
      }
      const dW = meanDist(p, ctx.wall), dI = meanDist(p, ctx.inner);
      const kind: PieceKind = /hinterland/i.test(`${t.name} ${t.description}`) ? 'hinterland' : Math.min(dW, dI) <= 40 ? (dI < dW ? 'hinterland' : 'original') : 'segment';
      lines.push({ ids: [id], kind, paths: [p], pts: [], tags: [t] });
    } else {
      let lon = e.lon ?? e.center?.lon;
      let lat = e.lat ?? e.center?.lat;
      if ((lon == null || lat == null) && geom.length) { lon = geom.reduce((s, g) => s + g.lon, 0) / geom.length; lat = geom.reduce((s, g) => s + g.lat, 0) / geom.length; }
      if (lon == null || lat == null) continue;
      let kind: PieceKind;
      if (what === 'tower') kind = 'tower';
      else {
        const dW = distToLines(lon, lat, ctx.wall), dI = distToLines(lon, lat, ctx.inner);
        kind = RELOCATED_TEXT.test(`${t.description ?? ''} ${t.inscription ?? ''}`) || Math.min(dW, dI) > 25 ? 'segment' : dI < dW ? 'hinterland' : 'original';
      }
      points.push({ ids: [id], kind, paths: [], pts: [[+lon.toFixed(6), +lat.toFixed(6)]], tags: [t] });
    }
  }
  for (const x of ctx.extra ?? []) {
    if (points.some((p) => p.ids.includes(x.id))) continue;
    const t = { name: x.name };
    const dW = distToLines(x.lon, x.lat, ctx.wall), dI = distToLines(x.lon, x.lat, ctx.inner);
    const kind: PieceKind = x.tower ? 'tower' : Math.min(dW, dI) > 25 ? 'segment' : dI < dW ? 'hinterland' : 'original';
    points.push({ ids: [x.id], kind, paths: [], pts: [[x.lon, x.lat]], tags: [t] });
  }
  // towers must stand near the course (watchtowers elsewhere are other towers); segments anywhere in the area
  const near = (x: number, y: number, m: number) => distToLines(x, y, [...ctx.course, ...ctx.inner]) <= m;
  const towers = points.filter((p) => p.kind !== 'tower' || near(p.pts[0][0], p.pts[0][1], 600));

  // group lines of the same kind whose vertices come within 30 m of each other
  const groups: Raw[] = [];
  const close = (a: Raw, b: Raw) => a.paths.some((p) => b.paths.some((q) => {
    for (let i = 0; i < p.length; i += 2) if (distToLines(p[i], p[i + 1], [q]) <= 30) return true;
    return false;
  }));
  for (const l of lines) {
    const hits = groups.filter((g) => g.kind === l.kind && close(g, l));
    if (!hits.length) { groups.push(l); continue; }
    const g = hits[0];
    g.ids.push(...l.ids); g.paths.push(...l.paths); g.tags.push(...l.tags);
    for (const o of hits.slice(1)) { g.ids.push(...o.ids); g.paths.push(...o.paths); g.tags.push(...o.tags); groups.splice(groups.indexOf(o), 1); }
  }
  // points: dropped when on a line piece (the same thing mapped twice) or within 30 m of an earlier point
  const kept: Raw[] = [];
  for (const p of towers) {
    const [x, y] = p.pts[0];
    if (p.kind !== 'tower' && groups.some((g) => distToLines(x, y, g.paths) <= 30)) continue;
    const dup = kept.find((k) => dm(k.pts[0][0], k.pts[0][1], x, y) <= 30);
    if (dup) { dup.ids.push(...p.ids); dup.tags.push(...p.tags); continue; }
    kept.push(p);
  }

  const LABEL: Record<PieceKind, string> = { original: 'Original Wall', hinterland: 'Hinterland wall', segment: 'Wall segments', tower: 'Watchtower' };
  const out: Omit<WallPiece, 'photo'>[] = [];
  for (const g of [...groups, ...kept]) {
    const lengthM = Math.round(g.paths.reduce((s, p) => s + wallLen(p), 0));
    if (g.paths.length && lengthM < 2) continue;
    let lon: number, lat: number;
    if (g.paths.length) {
      const longest = [...g.paths].sort((a, b) => pathLen(b) - pathLen(a))[0];
      const half = pathLen(longest) / 2;
      let acc = 0; lon = longest[0]; lat = longest[1];
      for (let i = 2; i < longest.length; i += 2) {
        const d = dm(longest[i - 2], longest[i - 1], longest[i], longest[i + 1]);
        if (acc + d >= half) { const f = d ? (half - acc) / d : 0; lon = longest[i - 2] + f * (longest[i] - longest[i - 2]); lat = longest[i - 1] + f * (longest[i + 1] - longest[i - 1]); break; }
        acc += d;
      }
    } else [lon, lat] = g.pts[0];
    const site = ctx.sites
      .filter((s) => !/^(berlin wall|berliner mauer)$/i.test(s.name.trim()))
      .map((s) => ({ s, d: g.paths.length ? distToLines(s.lon, s.lat, g.paths) : dm(s.lon, s.lat, lon, lat) }))
      .filter((x) => x.d <= 400).sort((a, b) => a.d - b.d)[0] ?? null;
    const named = g.tags.map((t) => t.name).find((n) => n && !GENERIC_NAME.test(n.trim()));
    const area = ctx.area(lon, lat);
    // only the big open-air sites name a stretch after themselves (other headline places nearby are museums, chapels…)
    const siteName = site && /^(east side gallery|berlin wall memorial|gedenkstätte berliner mauer|mauerpark)$/i.test(site.s.name.trim()) && (site.d <= 150 || (lengthM >= 100 && site.d <= 300)) ? site.s.name : null;
    const label = g.paths.length && g.kind === 'segment' ? 'Wall stretch' : LABEL[g.kind];
    const name = named ?? siteName ?? `${label}${area ? `, ${area}` : ''}`;
    const heights = g.tags.map((t) => parseFloat(t.height ?? '')).filter((h) => h > 0 && h < 30);
    const desc = g.tags.map((t) => t.description).find((d) => d && !/^(beobachtungsturm|mauerreste|hinterlandmauer|reste der berliner mauer|segment der berliner mauer|mauerstück)$/i.test(d.trim())) ?? null;
    out.push({
      id: g.ids[0], osm: g.ids, name, kind: g.kind,
      paths: g.paths.map((p) => p.map((v) => +v.toFixed(6))),
      lon: +lon.toFixed(6), lat: +lat.toFixed(6), lengthM,
      heightM: heights.length ? Math.max(...heights) : null,
      dist: Math.round(g.paths.length ? Math.min(...g.paths.map((p) => meanDist(p, ctx.course))) : distToLines(lon, lat, ctx.course)),
      area, near: site ? site.s.name : null, description: desc,
      mural: g.tags.some(isMural) || artNear(art, g.paths, g.pts),
      // file names for the photo pass (dropped before output)
      ...({ _files: g.tags.flatMap(photoFiles), _qids: g.tags.map((t) => t.wikidata).filter((q) => q && q !== 'Q5086') } as any),
    });
  }
  return out.sort((a, b) => b.lengthM - a.lengthM || a.name.localeCompare(b.name));
}

/** tourism=artwork painted on something (mural, graffiti, street art) */
const isArtwork = (t: Record<string, string>) => t.tourism === 'artwork' && /mural|graffiti|street_art/i.test(t.artwork_type ?? '');
/** Is a painted-artwork node within 15 m of the piece (its lines, or 20 m of its point)? */
function artNear(art: number[], paths: number[][], pts: [number, number][]): boolean {
  for (let i = 0; i < art.length; i += 2) {
    if (paths.length ? distToLines(art[i], art[i + 1], paths) <= 15 : pts.some(([x, y]) => dm(x, y, art[i], art[i + 1]) <= 20)) return true;
  }
  return false;
}
const MURAL_TEXT = /\b(gallery|galerie|graffiti|mural|murals|wandbild|wandmalerei|bemal|street ?art)/i;
/** Do an element's own OSM tags say it is painted (a mural / graffiti gallery)? */
export function isMural(t: Record<string, string>): boolean {
  if (/mural|graffiti|street_art|painting/i.test(t.artwork_type ?? '')) return true;
  if (Object.keys(t).some((k) => k === 'mural' || k.startsWith('mural:'))) return true;
  return MURAL_TEXT.test(t.name ?? '') || MURAL_TEXT.test(t.description ?? '') || MURAL_TEXT.test(t['name:en'] ?? '');
}

/** Commons file names from OSM tags (wikimedia_commons=File:…, image=…commons…/File:…). */
export function photoFiles(t: Record<string, string>): string[] {
  const out: string[] = [];
  const wc = t.wikimedia_commons ?? '';
  if (/^File:/i.test(wc)) out.push(wc.slice(5).trim());
  const im = t.image ?? '';
  const m = /(?:commons\.wikimedia\.org\/wiki\/|^)File:(.+)$/i.exec(im);
  if (m) { try { out.push(decodeURIComponent(m[1]).replace(/_/g, ' ').trim()); } catch { out.push(m[1]); } }
  return out;
}

/** Add Commons photos: OSM file tags first, then Wikidata P18 of the pieces' own items, and a photo found earlier by place. */
export async function addPiecePhotos(pieces: Omit<WallPiece, 'photo'>[], old: Map<string, WallPiece>): Promise<WallPiece[]> {
  const qids = [...new Set(pieces.flatMap((p) => (p as any)._qids as string[]))];
  const p18 = new Map<string, string>();
  if (qids.length) {
    try {
      const q = `SELECT ?item ?img WHERE { VALUES ?item { ${qids.map((x) => 'wd:' + x).join(' ')} } ?item wdt:P18 ?img }`;
      const res = await fetch('https://query.wikidata.org/sparql?query=' + encodeURIComponent(q), { headers: { 'user-agent': USER_AGENT, accept: 'application/sparql-results+json' }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) for (const b of ((await res.json()) as any)?.results?.bindings ?? []) {
        const f = fileFromP18(String(b.img?.value ?? ''));
        if (f) p18.set(String(b.item.value).split('/').pop()!, f);
      }
    } catch { /* photos are optional */ }
  }
  const want = new Map<string, string>(); // piece id → file
  for (const p of pieces) {
    const f = ((p as any)._files as string[])[0] ?? ((p as any)._qids as string[]).map((q) => p18.get(q)).find(Boolean);
    if (f) want.set(p.id, f);
  }
  // Pieces whose photo an earlier top-up found by place (topUpPhotos) keep that file; no request here.
  for (const p of pieces) {
    if (want.has(p.id)) continue;
    const had = old.get(p.id)?.photo?.page; if (!had) continue;
    try { const f = decodeURIComponent(had.split('/File:')[1] ?? '').replace(/_/g, ' '); if (f) want.set(p.id, f); } catch { /* skip */ }
  }
  let photos = new Map<string, CommonsPhoto | null>();
  try { if (want.size) photos = (await commonsPhotos([...new Set(want.values())])).photos; } catch { /* keep old */ }
  return pieces.map((p) => {
    const { _files: _f, _qids: _q, ...rest } = p as any;
    const f = want.get(p.id);
    const photo = f ? (photos.has(f) ? photos.get(f) ?? null : old.get(p.id)?.photo ?? null) : null;
    return { ...rest, photo } as WallPiece;
  });
}

/** Commons geo lookups per top-up (a Worker run may only make so many outgoing requests); the rest follow next time. */
const GEO_PER_RUN = 15;
const RETRY_AFTER_MS = 30 * 86400e3;
/**
 * For pieces OSM and Wikidata name no photo for: a geotagged Commons photo of the Wall taken right there (nearest
 * first; a tower prefers one of a tower). Up to GEO_PER_RUN lookups a call, a second apart; a piece that found nothing
 * is tried again after 30 days. Returns how many pieces changed (0: nothing to save).
 */
export async function topUpPhotos(list: WallPiece[], now = Date.now()): Promise<number> {
  const todo = list.filter((p) => !p.photo && !((p as any).photoTried > now - RETRY_AFTER_MS)).slice(0, GEO_PER_RUN);
  if (!todo.length) return 0;
  const found = new Map<WallPiece, string>();
  for (const p of todo) {
    const tower = /watch|tower|turm/i.test(p.name), r = Math.min(100, Math.max(25, (p.lengthM ?? 0) / 2 + 15));
    const files = await nearbyFiles(p.lat, p.lon, r, tower ? /(turm|tower)/i : undefined);
    if (files[0]) found.set(p, files[0]);
    (p as any).photoTried = now;
    await new Promise((res) => setTimeout(res, 1000));
  }
  if (found.size) {
    try {
      const { photos } = await commonsPhotos([...new Set(found.values())]);
      for (const [p, f] of found) p.photo = photos.get(f) ?? null;
    } catch { /* tried again in 30 days */ }
  }
  return todo.length;
}
