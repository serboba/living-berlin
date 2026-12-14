// Real traffic data for the traffic layer, shared by the server connector (server/src/feeds/viz-traffic.ts) and the
// browser layer (web/src/layers/feeds/traffic.ts): payload types, a compact path codec and a spatial index that
// matches road pieces to the nearest polyline with a similar direction.
//
// Sources (both verified Dec 2026, see NOTES.md "Real traffic data"):
//  - Live level of service ("Verkehrslage") per directed road section: VIZ Berlin GeoServer, WFS layer
//    mdh:vmzlos-step (VMZ Berlin / HERE), ~18,400 sections inside Berlin, values change every 1–2 minutes.
//  - Yearly volumes "Verkehrsmengen DTVw 2023" (average Mon–Thu vehicles per 24 h): Geoportal Berlin WFS,
//    dl-de/zero-2.0, ~8,300 links of the main road network.

/** Level of service as the VIZ feed codes it (`los`): 3 free, 2 heavy, 1 slow, 0 jam, 7 closed. */
export type Los = 0 | 1 | 2 | 3 | 7;

export const LOS_INFO: Record<Los, { label: string; de: string }> = {
  3: { label: 'Free flow', de: 'frei' },
  2: { label: 'Heavy traffic', de: 'zähflüssig' },
  1: { label: 'Slow, stop-and-go', de: 'stockend' },
  0: { label: 'Traffic jam', de: 'Stau' },
  7: { label: 'Closed', de: 'gesperrt' },
};

/** Road category of the Berlin road network plan (StEP): 1 = I (city-wide) … 4 = IV (local); 0 = other. */
export const CATEGORY_LABEL = ['Other road', 'Main road (category I)', 'Main road (category II)', 'Collector road (category III)', 'Supplementary road (category IV)'];

/** Static network, rebuilt daily on the server: directed LOS sections, each with the name and DTVw volume of the nearest volume link. */
export interface TrafficNet {
  builtAt: number;
  /** Year of the volume counts (DTVw). */
  dtvYear: number;
  /** Directed road sections of the live feed, sorted by `gid` (the feed's row id). Parallel arrays. */
  segs: {
    gid: number[];
    cat: number[]; // CATEGORY_LABEL index
    ff: number[]; // free-flow speed, km/h (rounded)
    name: number[]; // index into `names`, -1 = unknown (no DTVw link nearby)
    dtv: number[]; // DTVw of the nearest volume link (vehicles / weekday, both directions), 0 = none
    path: number[][]; // encodePath
  };
  /** Number of DTVw volume links the sections were matched against (their geometry stays on the server). */
  linkCount: number;
  names: string[];
}

/** Live values, aligned with TrafficNet.segs (same order). */
export interface TrafficLive {
  /** builtAt of the network these values are aligned with. */
  net: number;
  /** When the server fetched them (ms). */
  at: number;
  /** When any value last changed (ms): the feed carries no timestamp, so this is our best "measured at". */
  changedAt: number;
  /** One character per section: '0' '1' '2' '3' '7' = LOS, '-' = no value. */
  los: string;
  /** Average speed, km/h (rounded), -1 = no value. */
  v: number[];
  counts: { free: number; heavy: number; slow: number; jam: number; closed: number; none: number };
}

// ---------- path codec: integer 1e-5 degrees (~1 m), first point absolute, then deltas ----------

export function encodePath(coords: number[][]): number[] {
  const out: number[] = [];
  let px = 0, py = 0;
  coords.forEach(([x, y], i) => {
    const ix = Math.round(x * 1e5), iy = Math.round(y * 1e5);
    if (i && ix === px && iy === py) return; // duplicate after rounding
    out.push(ix - px, iy - py);
    px = ix; py = iy;
  });
  return out;
}

/** Flat [lon, lat, lon, lat, …]. */
export function decodePath(a: number[]): Float64Array {
  const out = new Float64Array(a.length);
  let x = 0, y = 0;
  for (let i = 0; i + 1 < a.length; i += 2) {
    x += a[i]; y += a[i + 1];
    out[i] = x / 1e5; out[i + 1] = y / 1e5;
  }
  return out;
}

// ---------- spatial index ----------

const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320; // m per degree lon (Berlin)
const KY = 110_574;
const CELL_X = 0.0015, CELL_Y = 0.001; // ≈ 100 × 110 m

export interface Match { i: number; dist: number; cos: number }

/** Polylines (flat lon/lat arrays) in a uniform grid; finds the nearest one to a point that runs in a similar direction. */
export class PolyIndex {
  private grid = new Map<number, number[]>(); // cell → [poly, vertex, poly, vertex, …]
  constructor(readonly polys: Float64Array[]) {
    polys.forEach((p, pi) => {
      for (let v = 0; v + 3 < p.length; v += 2) {
        const x0 = Math.floor(Math.min(p[v], p[v + 2]) / CELL_X), x1 = Math.floor(Math.max(p[v], p[v + 2]) / CELL_X);
        const y0 = Math.floor(Math.min(p[v + 1], p[v + 3]) / CELL_Y), y1 = Math.floor(Math.max(p[v + 1], p[v + 3]) / CELL_Y);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) continue; // absurdly long segment (bad data)
        for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
          const k = gx * 1_000_003 + gy;
          const c = this.grid.get(k);
          if (c) c.push(pi, v); else this.grid.set(k, [pi, v]);
        }
      }
    });
  }

  /**
   * Nearest polyline within `maxM` metres of (lon, lat) whose local direction matches the unit vector (dx, dy)
   * (metres east/north): `directed` requires cos ≥ minCos, otherwise |cos| ≥ minCos. Ties go to the better-aligned one.
   */
  nearest(lon: number, lat: number, dx: number, dy: number, maxM: number, minCos: number, directed: boolean): Match | null {
    const ex = maxM / KX, ey = maxM / KY;
    const gx0 = Math.floor((lon - ex) / CELL_X), gx1 = Math.floor((lon + ex) / CELL_X);
    const gy0 = Math.floor((lat - ey) / CELL_Y), gy1 = Math.floor((lat + ey) / CELL_Y);
    let best: Match | null = null, bestScore = Infinity;
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
      const c = this.grid.get(gx * 1_000_003 + gy);
      if (!c) continue;
      for (let q = 0; q < c.length; q += 2) {
        const p = this.polys[c[q]], v = c[q + 1];
        const ax = (p[v] - lon) * KX, ay = (p[v + 1] - lat) * KY;
        const sx = (p[v + 2] - p[v]) * KX, sy = (p[v + 3] - p[v + 1]) * KY;
        const L2 = sx * sx + sy * sy;
        if (L2 < 1e-6) continue;
        const t = Math.min(1, Math.max(0, -(ax * sx + ay * sy) / L2));
        const dist = Math.hypot(ax + t * sx, ay + t * sy);
        if (dist > maxM) continue;
        const L = Math.sqrt(L2);
        const cos = (sx * dx + sy * dy) / L;
        if ((directed ? cos : Math.abs(cos)) < minCos) continue;
        const score = dist + (1 - Math.abs(cos)) * 25;
        if (score < bestScore) { bestScore = score; best = { i: c[q], dist, cos }; }
      }
    }
    return best;
  }
}

/** Point and unit direction (metres east/north) at the middle of a flat lon/lat polyline (by length). */
export function midOf(p: Float64Array | number[]): { lon: number; lat: number; dx: number; dy: number } | null {
  const n = p.length / 2;
  if (n < 2) return null;
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot((p[i * 2] - p[i * 2 - 2]) * KX, (p[i * 2 + 1] - p[i * 2 - 1]) * KY);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    const sx = (p[i * 2] - p[i * 2 - 2]) * KX, sy = (p[i * 2 + 1] - p[i * 2 - 1]) * KY;
    const l = Math.hypot(sx, sy);
    if (l > 0 && (acc + l >= total / 2 || i === n - 1)) {
      const t = Math.min(1, Math.max(0, (total / 2 - acc) / l));
      return { lon: p[i * 2 - 2] + t * (p[i * 2] - p[i * 2 - 2]), lat: p[i * 2 - 1] + t * (p[i * 2 + 1] - p[i * 2 - 1]), dx: sx / l, dy: sy / l };
    }
    acc += l;
  }
  return null;
}
