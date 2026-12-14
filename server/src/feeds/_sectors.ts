// Divided Berlin (1945–1990): the four sectors, built from official data, and the border crossings of 1961–1989.
// Used by the berlin-wall connector (its payload's `divided` part); a helper module, not a feed of its own.
//
// Sectors: the sector boundaries followed the 20 boroughs of Greater Berlin as drawn in 1920/1938 (the "Alt-Bezirke";
// Marzahn, Hohenschönhausen and Hellersdorf were split off Soviet-sector boroughs in 1979–1986). Berlin's 2001 boroughs
// merged those old ones without moving their boundaries, and every one of today's 97 localities (Ortsteile) lies inside
// exactly one old borough. So: official ALKIS Ortsteile polygons (Geoportal Berlin WFS
// https://gdi.berlin.de/services/wfs/alkis_ortsteile, dl-de/zero-2.0) → grouped into the old boroughs → into sectors,
// merged by cancelling the edges two neighbours share (ALKIS is topologically clean: neighbours share their vertices).
// Not reproduced (documented in the cards instead of drawn): West Staaken (de jure in the British sector, under Soviet
// and from 1951 GDR control), the small exclaves and the land swaps of 1971/72 and 1988 (e.g. the Lenné triangle).
//
// Crossings: positions from Wikidata (CC0), facts from the English Wikipedia article "Berlin border crossings"
// (CC BY-SA 4.0), checked against the Wall course (each must lie within a few hundred metres of it).
import { USER_AGENT } from '../core/connector.ts';

export type SectorId = 'us' | 'uk' | 'fr' | 'su';
type Ring = number[]; // flat [lon, lat, lon, lat, …], closed (first point repeated at the end) when it comes from the WFS
/** A polygon: rings of flat coordinates, outer ring first (counter-clockwise), then holes. */
export type FlatPolygon = number[][];

/** Each Ortsteil (ALKIS name) → its pre-2001 borough. */
export const ORTSTEIL_DISTRICT: Record<string, string> = {
  // 01 Mitte (2001) = old Mitte + Tiergarten + Wedding
  Mitte: 'Mitte',
  Moabit: 'Tiergarten', Hansaviertel: 'Tiergarten', Tiergarten: 'Tiergarten',
  Wedding: 'Wedding', Gesundbrunnen: 'Wedding',
  // 02 Friedrichshain-Kreuzberg
  Friedrichshain: 'Friedrichshain', Kreuzberg: 'Kreuzberg',
  // 03 Pankow = Prenzlauer Berg + Weißensee + Pankow
  'Prenzlauer Berg': 'Prenzlauer Berg',
  Weißensee: 'Weißensee', Blankenburg: 'Weißensee', Heinersdorf: 'Weißensee', Karow: 'Weißensee', 'Stadtrandsiedlung Malchow': 'Weißensee',
  Pankow: 'Pankow', Blankenfelde: 'Pankow', Buch: 'Pankow', 'Französisch Buchholz': 'Pankow', Niederschönhausen: 'Pankow', Rosenthal: 'Pankow', Wilhelmsruh: 'Pankow',
  // 04 Charlottenburg-Wilmersdorf
  Charlottenburg: 'Charlottenburg', Westend: 'Charlottenburg', 'Charlottenburg-Nord': 'Charlottenburg',
  Wilmersdorf: 'Wilmersdorf', Schmargendorf: 'Wilmersdorf', Grunewald: 'Wilmersdorf', Halensee: 'Wilmersdorf',
  // 05 Spandau
  Spandau: 'Spandau', Haselhorst: 'Spandau', Siemensstadt: 'Spandau', Staaken: 'Spandau', Gatow: 'Spandau', Kladow: 'Spandau', Hakenfelde: 'Spandau', 'Falkenhagener Feld': 'Spandau', Wilhelmstadt: 'Spandau',
  // 06 Steglitz-Zehlendorf
  Steglitz: 'Steglitz', Lichterfelde: 'Steglitz', Lankwitz: 'Steglitz',
  Zehlendorf: 'Zehlendorf', Dahlem: 'Zehlendorf', Nikolassee: 'Zehlendorf', Wannsee: 'Zehlendorf', Schlachtensee: 'Zehlendorf',
  // 07 Tempelhof-Schöneberg
  Schöneberg: 'Schöneberg', Friedenau: 'Schöneberg',
  Tempelhof: 'Tempelhof', Mariendorf: 'Tempelhof', Marienfelde: 'Tempelhof', Lichtenrade: 'Tempelhof',
  // 08 Neukölln
  Neukölln: 'Neukölln', Britz: 'Neukölln', Buckow: 'Neukölln', Rudow: 'Neukölln', Gropiusstadt: 'Neukölln',
  // 09 Treptow-Köpenick
  'Alt-Treptow': 'Treptow', Plänterwald: 'Treptow', Baumschulenweg: 'Treptow', Johannisthal: 'Treptow', Niederschöneweide: 'Treptow', Altglienicke: 'Treptow', Adlershof: 'Treptow', Bohnsdorf: 'Treptow',
  Köpenick: 'Köpenick', Oberschöneweide: 'Köpenick', Friedrichshagen: 'Köpenick', Rahnsdorf: 'Köpenick', Grünau: 'Köpenick', Müggelheim: 'Köpenick', Schmöckwitz: 'Köpenick',
  // 10 Marzahn-Hellersdorf
  Marzahn: 'Marzahn', Biesdorf: 'Marzahn',
  Hellersdorf: 'Hellersdorf', Kaulsdorf: 'Hellersdorf', Mahlsdorf: 'Hellersdorf',
  // 11 Lichtenberg = old Lichtenberg + Hohenschönhausen
  Lichtenberg: 'Lichtenberg', Friedrichsfelde: 'Lichtenberg', Karlshorst: 'Lichtenberg', Rummelsburg: 'Lichtenberg', Fennpfuhl: 'Lichtenberg',
  'Alt-Hohenschönhausen': 'Hohenschönhausen', 'Neu-Hohenschönhausen': 'Hohenschönhausen', Falkenberg: 'Hohenschönhausen', Malchow: 'Hohenschönhausen', Wartenberg: 'Hohenschönhausen',
  // 12 Reinickendorf
  Reinickendorf: 'Reinickendorf', Tegel: 'Reinickendorf', Konradshöhe: 'Reinickendorf', Heiligensee: 'Reinickendorf', Frohnau: 'Reinickendorf', Hermsdorf: 'Reinickendorf', Waidmannslust: 'Reinickendorf', Lübars: 'Reinickendorf', Wittenau: 'Reinickendorf', 'Märkisches Viertel': 'Reinickendorf', Borsigwalde: 'Reinickendorf',
};

export const DISTRICT_SECTOR: Record<string, SectorId> = {
  Kreuzberg: 'us', Neukölln: 'us', Tempelhof: 'us', Schöneberg: 'us', Steglitz: 'us', Zehlendorf: 'us',
  Tiergarten: 'uk', Charlottenburg: 'uk', Wilmersdorf: 'uk', Spandau: 'uk',
  Wedding: 'fr', Reinickendorf: 'fr',
  Mitte: 'su', 'Prenzlauer Berg': 'su', Friedrichshain: 'su', Pankow: 'su', Weißensee: 'su', Hohenschönhausen: 'su', Lichtenberg: 'su',
  Marzahn: 'su', Hellersdorf: 'su', Treptow: 'su', Köpenick: 'su',
};

/** Facts per sector (dates and places as given by the English Wikipedia articles on the sectors' history, West
 *  Berlin, East Berlin, the Berlin Blockade and the Allied Kommandatura). */
export const SECTOR_INFO: Record<SectorId, { name: string; label: string; power: string; held: string; facts: string; wiki: string }> = {
  us: {
    name: 'American sector', label: 'AMERICAN SECTOR', power: 'United States', held: 'July 1945 – October 1990',
    facts: 'US troops moved in in early July 1945. Headquarters on Clayallee in Dahlem; Tempelhof airport was the hub of the Berlin Airlift (June 1948 – September 1949). John F. Kennedy spoke at Schöneberg town hall on 26 June 1963 ("Ich bin ein Berliner"). Checkpoint Charlie, on the Kreuzberg border, was the Allied crossing into East Berlin. The last US troops left in 1994.',
    wiki: 'en:West Berlin',
  },
  uk: {
    name: 'British sector', label: 'BRITISH SECTOR', power: 'United Kingdom', held: 'July 1945 – October 1990',
    facts: 'British troops moved in in early July 1945. Headquarters at the Olympic Stadium grounds in Westend; RAF Gatow was an Airlift airfield. Spandau Prison held the war criminals sentenced at Nuremberg (Rudolf Hess until 1987); the Soviet memorial in the Tiergarten stood inside the British sector. West Staaken, part of Spandau, was handed to Soviet control in a 1945 land swap for Gatow and taken over by the GDR in 1951. The last British troops left in 1994.',
    wiki: 'en:West Berlin',
  },
  fr: {
    name: 'French sector', label: 'SECTEUR FRANÇAIS', power: 'France', held: 'August 1945 – October 1990',
    facts: 'France was not party to the 1944 London Protocol; its sector (Reinickendorf and Wedding) was carved out of the British share and handed over in August 1945. Tegel airfield was built in about 90 days during the Airlift in 1948, and French troops blew up the radio masts there of the Soviet-controlled Berliner Rundfunk in December 1948. Headquarters: Quartier Napoléon in Wittenau. The last French troops left in 1994.',
    wiki: 'en:West Berlin',
  },
  su: {
    name: 'Soviet sector', label: 'СОВЕТСКИЙ СЕКТОР · SOVIET SECTOR', power: 'Soviet Union', held: 'May 1945 – October 1990',
    facts: 'The Red Army took Berlin on 2 May 1945; the German surrender was signed in Karlshorst on 8 May 1945, later the Soviet headquarters. The Soviets left the Allied Kommandatura in June 1948 and blockaded West Berlin (June 1948 – May 1949). The sector became East Berlin, which the GDR made its capital in 1949 (the Western Allies never recognised that). The uprising of 17 June 1953 began here. The last Soviet troops left Germany in 1994.',
    wiki: 'en:East Berlin',
  },
};

/** Known differences between the sector map (old boroughs) and the line actually held in 1961–1989. */
export const SECTOR_NOTES: string[] = [
  'West Staaken (west of the Wall in Staaken, Spandau): de jure British sector, but under Soviet control from 1945 and part of the GDR from 1951 to 1990, so the Wall ran east of it.',
  'Steinstücken (Wannsee, American sector): an exclave surrounded by GDR territory until a 1971 land swap gave it a walled road corridor.',
  'Lenné triangle (Potsdamer Platz): Soviet-sector land outside the Wall, handed to West Berlin in the 1988 land swap.',
  'Smaller exclaves and land swaps (Eiskeller, Erlengrund, Fichtewiese and others, 1971/72 and 1988) are not drawn.',
];

// ---------------------------------------------------------------------------------------------------------------------
// geometry

const R = 6371008.8;
const rad = Math.PI / 180;
const Q = 1e7; // vertex quantum for matching shared edges (1e-7° ≈ 1 cm)

/** Signed area (shoelace, degrees²; > 0 = counter-clockwise). */
export function ringArea(r: Ring): number {
  let a = 0;
  const n = r.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += r[2 * i] * r[2 * j + 1] - r[2 * j] * r[2 * i + 1];
  }
  return a / 2;
}
/** Area in km² of a polygon (outer minus holes). */
export function polygonKm2(p: FlatPolygon): number {
  const k = (rad * R / 1000) ** 2 * Math.cos(52.5 * rad);
  return p.reduce((s, r, i) => s + (i === 0 ? 1 : -1) * Math.abs(ringArea(r)), 0) * k;
}
const open = (r: Ring): Ring => (r.length >= 4 && r[0] === r[r.length - 2] && r[1] === r[r.length - 1] ? r.slice(0, -2) : r);
const reverseRing = (r: Ring): Ring => { const o: Ring = []; for (let i = r.length - 2; i >= 0; i -= 2) o.push(r[i], r[i + 1]); return o; };

export function pointInRing(x: number, y: number, r: Ring): boolean {
  let inside = false;
  const n = r.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = r[2 * i], yi = r[2 * i + 1], xj = r[2 * j], yj = r[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function pointInPolygon(x: number, y: number, p: FlatPolygon): boolean {
  if (!p.length || !pointInRing(x, y, p[0])) return false;
  for (let i = 1; i < p.length; i++) if (pointInRing(x, y, p[i])) return false;
  return true;
}

/**
 * Merge polygons that share edges (a "dissolve"): every directed edge is added unless its reverse is already there,
 * in which case both cancel (an inner boundary). The remaining edges are walked into rings; counter-clockwise rings
 * are outer boundaries, clockwise ones holes, assigned to the outer ring that contains them.
 */
export function dissolve(polys: FlatPolygon[]): FlatPolygon[] {
  const key = (x: number, y: number) => `${Math.round(x * Q)},${Math.round(y * Q)}`;
  const edges = new Map<string, { a: string; b: string; bx: number; by: number }>();
  for (const p of polys) {
    p.forEach((raw, ri) => {
      let r = open(raw);
      if (r.length < 6) return;
      const ccw = ringArea(r) > 0;
      if ((ri === 0) !== ccw) r = reverseRing(r); // outer CCW, holes CW
      const n = r.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = key(r[2 * i], r[2 * i + 1]), b = key(r[2 * j], r[2 * j + 1]);
        if (a === b) continue;
        const rev = `${b}>${a}`;
        if (edges.has(rev)) edges.delete(rev);
        else edges.set(`${a}>${b}`, { a, b, bx: r[2 * j], by: r[2 * j + 1] });
      }
    });
  }
  const out = new Map<string, { a: string; b: string; bx: number; by: number }[]>();
  for (const e of edges.values()) {
    const l = out.get(e.a);
    if (l) l.push(e); else out.set(e.a, [e]);
  }
  const rings: Ring[] = [];
  for (const start of [...out.keys()]) {
    while (out.get(start)?.length) {
      const ring: Ring = [];
      let e = out.get(start)!.pop()!;
      let guard = 0;
      while (guard++ < 1e7) {
        ring.push(e.bx, e.by);
        if (e.b === start) break;
        const nx = out.get(e.b);
        if (!nx?.length) break; // open chain (should not happen with clean input)
        e = nx.pop()!;
      }
      if (ring.length >= 6) rings.push(ring);
    }
  }
  const outers = rings.filter((r) => ringArea(r) > 0).map((r) => [r] as FlatPolygon);
  for (const h of rings.filter((r) => ringArea(r) < 0)) {
    // the smallest outer ring containing the hole's first vertex
    let best: FlatPolygon | null = null;
    for (const o of outers) if (pointInRing(h[0], h[1], o[0]) && (!best || Math.abs(ringArea(o[0])) < Math.abs(ringArea(best[0])))) best = o;
    if (best) best.push(h);
  }
  return outers.sort((a, b) => ringArea(b[0]) - ringArea(a[0]));
}

/** Douglas–Peucker on an open ring (metres), keeping at least 4 points. Rounds to 5 decimals. */
export function simplifyRing(r: Ring, tolM: number): Ring {
  const n = r.length / 2;
  if (n <= 4) return r.map((v) => +v.toFixed(5));
  const kx = Math.cos(52.5 * rad) * rad * R, ky = rad * R;
  const keep = new Uint8Array(n);
  // split the ring at its first point and the point farthest from it, so both halves are open chains
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = Math.hypot((r[2 * i] - r[0]) * kx, (r[2 * i + 1] - r[1]) * ky); if (d > fd) { fd = d; far = i; } }
  keep[0] = keep[far] = 1;
  const idx = (i: number) => i % n;
  const stack: [number, number][] = [[0, far], [far, n]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const ax = r[2 * idx(s)], ay = r[2 * idx(s) + 1], bx = r[2 * idx(e)], by = r[2 * idx(e) + 1];
    const dx = (bx - ax) * kx, dy = (by - ay) * ky, len2 = dx * dx + dy * dy;
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const px = (r[2 * idx(i)] - ax) * kx, py = (r[2 * idx(i) + 1] - ay) * ky;
      const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > md) { md = d; mi = i; }
    }
    if (mi >= 0 && md > tolM) { keep[idx(mi)] = 1; stack.push([s, mi], [mi, e]); }
  }
  const out: Ring = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(+r[2 * i].toFixed(5), +r[2 * i + 1].toFixed(5));
  return out;
}

export function simplifyPolygon(p: FlatPolygon, tolM: number, minKm2 = 0): FlatPolygon {
  const k = (rad * R / 1000) ** 2 * Math.cos(52.5 * rad);
  return p.filter((r, i) => i === 0 || Math.abs(ringArea(r)) * k >= minKm2).map((r) => simplifyRing(r, tolM)).filter((r) => r.length >= 6);
}

/** Distance (m) from a point to a polygon's boundary. */
function distToRings(x: number, y: number, p: FlatPolygon): number {
  const kx = Math.cos(y * rad) * rad * R, ky = rad * R;
  let best = Infinity;
  for (const r of p) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = (r[2 * j] - x) * kx, ay = (r[2 * j + 1] - y) * ky, bx = (r[2 * i] - x) * kx, by = (r[2 * i + 1] - y) * ky;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

/**
 * A good label point: well inside the polygon (like "polylabel") but pulled towards the city centre, so the labels of
 * all four sectors are on screen in an overview of the inner city. Grid search, refined twice.
 */
export function labelPoint(p: FlatPolygon, toward: [number, number] = [13.4, 52.515], pull = 0.2): [number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < p[0].length; i += 2) { minX = Math.min(minX, p[0][i]); maxX = Math.max(maxX, p[0][i]); minY = Math.min(minY, p[0][i + 1]); maxY = Math.max(maxY, p[0][i + 1]); }
  const kx = Math.cos(52.5 * rad) * rad * R, ky = rad * R;
  const score = (x: number, y: number) => {
    if (!pointInPolygon(x, y, p)) return -Infinity;
    const d = distToRings(x, y, p);
    return Math.min(d, 2500) - pull * Math.hypot((x - toward[0]) * kx, (y - toward[1]) * ky);
  };
  let best: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2], bs = -Infinity;
  let sx = (maxX - minX) / 40, sy = (maxY - minY) / 40, cx0 = minX, cy0 = minY, steps = 41;
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < steps; i++) for (let j = 0; j < steps; j++) {
      const x = cx0 + i * sx, y = cy0 + j * sy, s = score(x, y);
      if (s > bs) { bs = s; best = [x, y]; }
    }
    cx0 = best[0] - 2 * sx; cy0 = best[1] - 2 * sy; sx /= 10; sy /= 10; steps = 41;
  }
  return [+best[0].toFixed(5), +best[1].toFixed(5)];
}

// ---------------------------------------------------------------------------------------------------------------------
// build

export interface Sector {
  id: SectorId;
  name: string;
  label: string;
  power: string;
  held: string;
  /** short history (SECTOR_INFO) */
  facts: string;
  districts: string[];
  km2: number;
  /** label anchor */
  at: [number, number];
  polygons: FlatPolygon[];
}
export interface OldDistrict { name: string; sector: SectorId; at: [number, number]; polygons: FlatPolygon[] }

export interface Crossing {
  id: string; // Wikidata id
  name: string;
  /** West – East, e.g. "Wedding – Mitte" */
  between: string;
  lon: number;
  lat: number;
  /** who could cross there */
  who: string;
  mode: string;
  opened: string;
  closed: string;
  note: string | null;
  /** distance to the 1989 border (m) */
  dist: number;
  /** where the position comes from */
  posSource: string;
  extract: string | null;
  wiki: string | null;
}

export interface DividedData {
  sectors: Sector[];
  districts: OldDistrict[];
  crossings: Crossing[];
  /** Comparison of the West sectors' outer boundary with the 1989 Wall course */
  check: { medianM: number; p95M: number; within100: number; offKm: number; worst: { lon: number; lat: number; m: number }[] };
  notes: string[];
  /** Wikipedia leads per article tag ("en:West Berlin") for the sector cards */
  about: Record<string, { extract: string; url: string }>;
  source: { ortsteile: number; builtAt: number };
}

export interface GeoJsonFC { features?: { properties?: Record<string, unknown>; geometry?: { type: string; coordinates: any } | null }[] }

const OT_WFS = 'https://gdi.berlin.de/services/wfs/alkis_ortsteile?service=WFS&version=2.0.0&request=GetFeature&typeNames=alkis_ortsteile:ortsteile&outputFormat=application/json&srsName=EPSG:4326';

/** Point → Ortsteil name lookup over the WFS features (bbox prefilter). */
export function ortsteilLookup(fc: GeoJsonFC): (lon: number, lat: number) => string | null {
  const items = (fc.features ?? []).flatMap((f) => {
    const g = f.geometry;
    if (!g) return [];
    const polys: FlatPolygon[] = g.type === 'Polygon' ? [g.coordinates.map(flatRing)] : g.type === 'MultiPolygon' ? g.coordinates.map((p: number[][][]) => p.map(flatRing)) : [];
    return polys.map((p) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < p[0].length; i += 2) { x0 = Math.min(x0, p[0][i]); x1 = Math.max(x1, p[0][i]); y0 = Math.min(y0, p[0][i + 1]); y1 = Math.max(y1, p[0][i + 1]); }
      return { name: String(f.properties?.nam ?? ''), p, bb: [x0, y0, x1, y1] };
    });
  });
  return (lon, lat) => items.find((it) => lon >= it.bb[0] && lon <= it.bb[2] && lat >= it.bb[1] && lat <= it.bb[3] && pointInPolygon(lon, lat, it.p))?.name ?? null;
}

export async function fetchOrtsteile(): Promise<GeoJsonFC> {
  const res = await fetch(OT_WFS, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from gdi.berlin.de (alkis_ortsteile)`);
  const j = (await res.json()) as GeoJsonFC;
  if (!Array.isArray(j.features) || j.features.length < 90) throw new Error(`gdi.berlin.de: ${j.features?.length ?? 0} Ortsteile`);
  return j;
}

const flatRing = (c: number[][]): Ring => c.flatMap(([x, y]) => [x, y]);

/** Ortsteile → old boroughs → sectors. Throws if an Ortsteil is unknown (renamed/new) rather than guessing. */
export function buildSectors(fc: GeoJsonFC): { sectors: Sector[]; districts: OldDistrict[] } {
  const byDistrict = new Map<string, FlatPolygon[]>();
  for (const f of fc.features ?? []) {
    const name = String(f.properties?.nam ?? '').trim();
    const d = ORTSTEIL_DISTRICT[name];
    if (!d) throw new Error(`Ortsteil "${name}" has no old borough in the table`);
    const g = f.geometry;
    if (!g) continue;
    const polys: FlatPolygon[] = g.type === 'Polygon' ? [g.coordinates.map(flatRing)] : g.type === 'MultiPolygon' ? g.coordinates.map((p: number[][][]) => p.map(flatRing)) : [];
    const l = byDistrict.get(d) ?? [];
    l.push(...polys);
    byDistrict.set(d, l);
  }
  const missing = Object.keys(DISTRICT_SECTOR).filter((d) => !byDistrict.has(d));
  if (missing.length) throw new Error(`no Ortsteile for ${missing.join(', ')}`);
  const districts: OldDistrict[] = [];
  const merged = new Map<string, FlatPolygon[]>();
  for (const [name, polys] of byDistrict) {
    const m = dissolve(polys);
    merged.set(name, m);
    const simple = m.filter((p) => polygonKm2(p) >= 0.01).map((p) => simplifyPolygon(p, 20, 0.05));
    districts.push({ name, sector: DISTRICT_SECTOR[name], at: labelPoint(simple[0], [13.4, 52.515], 0.05), polygons: simple });
  }
  const sectors: Sector[] = (['us', 'uk', 'fr', 'su'] as SectorId[]).map((id) => {
    const names = Object.keys(DISTRICT_SECTOR).filter((d) => DISTRICT_SECTOR[d] === id);
    const polys = dissolve(names.flatMap((d) => merged.get(d) ?? []));
    // small leftovers (< 0.01 km²) are noise from the merge; exclaves are kept
    const kept = polys.filter((p) => polygonKm2(p) >= 0.01).map((p) => simplifyPolygon(p, 8, 0.02));
    const info = SECTOR_INFO[id];
    return {
      id, name: info.name, label: info.label, power: info.power, held: info.held, facts: info.facts, districts: names,
      km2: Math.round(polys.reduce((s, p) => s + polygonKm2(p), 0) * 10) / 10,
      at: labelPoint(kept[0], [13.4, 52.515], id === 'su' ? 0.35 : 0.2),
      polygons: kept,
    };
  });
  districts.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return { sectors, districts };
}

/** Distance (m) from a point to the nearest segment of any line (flat [lon, lat, …] lines). */
function distToLines(lon: number, lat: number, lines: number[][]): number {
  const kx = Math.cos(lat * rad) * rad * R, ky = rad * R;
  let best = Infinity;
  for (const l of lines) {
    for (let i = 2; i < l.length; i += 2) {
      const ax = (l[i - 2] - lon) * kx, ay = (l[i - 1] - lat) * ky, bx = (l[i] - lon) * kx, by = (l[i + 1] - lat) * ky;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * How closely the West sectors' outer boundary follows the 1989 border (`course` = wall + water border + political
 * border lines): sample the boundary every ~50 m and measure the distance to the course.
 */
export function compareWithWall(sectors: Sector[], course: number[][]): DividedData['check'] {
  const west = dissolve(sectors.filter((s) => s.id !== 'su').flatMap((s) => s.polygons));
  const kx = Math.cos(52.5 * rad) * rad * R, ky = rad * R;
  const ds: { lon: number; lat: number; m: number }[] = [];
  for (const p of west) {
    if (polygonKm2(p) < 1) continue; // the outer ring of West Berlin (holes, crumbs: skip)
    const r = p[0];
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = r[2 * i], y0 = r[2 * i + 1], x1 = r[2 * j], y1 = r[2 * j + 1];
      const len = Math.hypot((x1 - x0) * kx, (y1 - y0) * ky);
      const steps = Math.max(1, Math.round(len / 50));
      for (let s = 0; s < steps; s++) {
        const x = x0 + ((x1 - x0) * s) / steps, y = y0 + ((y1 - y0) * s) / steps;
        ds.push({ lon: +x.toFixed(5), lat: +y.toFixed(5), m: Math.round(distToLines(x, y, course)) });
      }
    }
  }
  const sorted = ds.map((d) => d.m).sort((a, b) => a - b);
  const q = (f: number) => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] ?? 0;
  // worst stretches: local maxima at least 1 km apart
  const worst: { lon: number; lat: number; m: number }[] = [];
  for (const d of [...ds].sort((a, b) => b.m - a.m)) {
    if (d.m < 150 || worst.length >= 8) break;
    if (worst.some((w) => Math.hypot((w.lon - d.lon) * kx, (w.lat - d.lat) * ky) < 1000)) continue;
    worst.push(d);
  }
  return {
    medianM: q(0.5), p95M: q(0.95),
    within100: Math.round((ds.filter((d) => d.m <= 100).length / Math.max(1, ds.length)) * 1000) / 10,
    offKm: Math.round((ds.filter((d) => d.m > 100).length * 50) / 100) / 10,
    worst,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// crossings

interface CrossingDef {
  id: string; name: string; between: string; who: string; mode: string; opened: string; closed: string; note?: string; wiki?: string;
  /** Position override where the Wikidata point is off: the point where the named OpenStreetMap road crosses the 1989
   *  wall course (computed from the OSM way's geometry and the Geoportal course, December 2026). */
  at?: { lon: number; lat: number; source: string };
}

/** The official checkpoints of 1961–1989 (Wikidata ids for the positions; facts: Wikipedia "Berlin border crossings"). */
export const CROSSINGS: CrossingDef[] = [
  { id: 'Q68689', name: 'Checkpoint Charlie', between: 'Kreuzberg (US) – Mitte', mode: 'Road and on foot', opened: 'August 1961', closed: 'Booth removed 22 June 1990',
    who: 'Foreigners, diplomats, Allied military personnel (and GDR citizens), not West Germans or West Berliners',
    note: 'Friedrichstraße / Zimmerstraße. US and Soviet tanks faced each other here on 27–28 October 1961.', wiki: 'en:Checkpoint Charlie' },
  { id: 'Q895863', name: 'Bornholmer Straße', between: 'Wedding (FR) – Prenzlauer Berg', mode: 'Road and on foot, over the Bösebrücke', opened: '1961', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners, West Germans, GDR citizens and diplomats',
    note: 'The first crossing to open on the night of 9 November 1989, at about 23:30.', wiki: 'en:Bornholmer Straße border crossing' },
  { id: 'Q119847727', name: 'Invalidenstraße', between: 'Tiergarten (UK) – Mitte', mode: 'Road, over the Sandkrugbrücke', opened: '23 August 1961', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners and GDR citizens' },
  { id: 'Q119849002', name: 'Chausseestraße', between: 'Wedding (FR) – Mitte', mode: 'Road', opened: '13 August 1961', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners and GDR citizens', note: 'Chausseestraße / Reinickendorfer Straße.' },
  { id: 'Q119893394', name: 'Heinrich-Heine-Straße', between: 'Kreuzberg (US) – Mitte', mode: 'Road; also goods and mail', opened: '13 August 1961', closed: '1 July 1990 (end of all border controls)',
    who: 'West Germans, GDR citizens and diplomats', note: 'Heinrich-Heine-Straße / Prinzenstraße, sometimes called "Checkpoint Delta".' },
  { id: 'Q111268873', name: 'Oberbaumbrücke', between: 'Kreuzberg (US) – Friedrichshain', mode: 'On foot only', opened: '13 August 1961; for West Berliners from December 1963', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners and GDR citizens (pedestrians)', note: 'The Spree itself was the border here: the whole river belonged to East Berlin.' },
  { id: 'Q119849498', name: 'Sonnenallee', between: 'Neukölln (US) – Treptow', mode: 'Road', opened: '13 August 1961', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners and GDR citizens',
    // Wikidata's point (Q119849498) lies 800 m inside Neukölln
    at: { lon: 13.47735, lat: 52.46211, source: 'where Sonnenallee (OSM way 26236061) crosses the 1989 wall course' } },
  { id: 'Q111268647', name: 'Bahnhof Friedrichstraße (Tränenpalast)', between: 'Inside East Berlin (Mitte)', mode: 'S-Bahn, U-Bahn and long-distance trains', opened: '1961 (the Tränenpalast hall in 1962)', closed: '1 July 1990 (end of all border controls)',
    who: 'West Berliners, West Germans, foreigners, diplomats, transit travellers and GDR citizens',
    note: 'Western and eastern trains met at this station. The departure hall became known as the "Palace of Tears" for the farewells there; it is now a museum.', wiki: 'en:Tränenpalast' },
  { id: 'Q660016', name: 'Drewitz–Dreilinden (Checkpoint Bravo)', between: 'Zehlendorf (US) – GDR (Kleinmachnow)', mode: 'Autobahn transit to West Germany', opened: '15 October 1969 at this site (the earlier crossing was further west)', closed: '1 July 1990 (end of all border controls)',
    who: 'Transit traffic to and from West Germany and abroad; travellers into the GDR; Allied forces (Checkpoint Bravo); BVG bus 99 to Potsdam', wiki: 'en:Checkpoint Bravo' },
  { id: 'Q119843759', name: 'Staaken (Heerstraße)', between: 'Spandau (UK) – GDR (West Staaken)', mode: 'Road transit (F 5) towards Hamburg', opened: '1951', closed: 'Transit moved to the new Hamburg autobahn crossing at Heiligensee/Stolpe in 1982',
    who: 'Transit traffic to and from Hamburg and northern Germany, including vehicles not allowed on the autobahn (bicycles, mopeds, tractors)',
    // Wikidata's point (Q119843759) is at the city limit, the far side of West Staaken (GDR from 1951)
    at: { lon: 13.14336, lat: 52.52418, source: 'where Heerstraße (OSM way 515037420) crosses the 1989 wall course' } },
  { id: 'Q119843825', name: 'Waltersdorfer Chaussee', between: 'Neukölln (US, Rudow) – GDR (Schönefeld)', mode: 'Road', opened: '1963', closed: '1 July 1990 (end of all border controls)',
    who: 'Travellers to and from Schönefeld airport (transfer bus) and West Berliners visiting the GDR' },
];

async function sparql(q: string): Promise<any> {
  const res = await fetch('https://query.wikidata.org/sparql?query=' + encodeURIComponent(q), {
    headers: { 'user-agent': USER_AGENT, accept: 'application/sparql-results+json' }, signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from query.wikidata.org`);
  return res.json();
}

/** Positions of the crossings from Wikidata (P625). */
export async function crossingPositions(): Promise<Map<string, [number, number]>> {
  const j = await sparql(`SELECT ?item ?c WHERE { VALUES ?item { ${CROSSINGS.map((c) => 'wd:' + c.id).join(' ')} } ?item wdt:P625 ?c }`);
  const out = new Map<string, [number, number]>();
  for (const b of j?.results?.bindings ?? []) {
    const id = String(b.item?.value ?? '').split('/').pop()!;
    const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(String(b.c?.value ?? ''));
    if (m && !out.has(id)) out.set(id, [+(+m[1]).toFixed(6), +(+m[2]).toFixed(6)]);
  }
  return out;
}

export function buildCrossings(pos: Map<string, [number, number]>, course: number[][], wiki: Map<string, { extract: string; url: string }>): Crossing[] {
  const out: Crossing[] = [];
  for (const c of CROSSINGS) {
    const p: [number, number] | undefined = c.at ? [c.at.lon, c.at.lat] : pos.get(c.id);
    if (!p) continue;
    const dist = Math.round(distToLines(p[0], p[1], course));
    // a crossing more than 1.5 km from the 1989 border would be a wrong item or position (Friedrichstraße station is ~900 m inside East Berlin)
    if (dist > 1500) { console.warn(`[berlin-wall] crossing ${c.name} (${c.id}) is ${dist} m from the border, dropped`); continue; }
    const w = c.wiki ? wiki.get(c.wiki) ?? null : null;
    out.push({ id: c.id, name: c.name, between: c.between, lon: p[0], lat: p[1], who: c.who, mode: c.mode, opened: c.opened, closed: c.closed, note: c.note ?? null, dist, posSource: c.at ? `OpenStreetMap, ${c.at.source}` : `Wikidata ${c.id}`, extract: w?.extract ?? null, wiki: w?.url ?? null });
  }
  return out;
}

/** Wikipedia articles whose lead paragraphs the cards use. */
export const DIVIDED_WIKI = ['en:West Berlin', 'en:East Berlin', ...CROSSINGS.flatMap((c) => (c.wiki ? [c.wiki] : []))];
