// Network drawing for the map: one simplified set of polylines per line (mode + short name), derived from the
// GTFS index's shapes. Shapes are taken greedily by how many trips use them; parts already drawn for the same line
// (the opposite direction, short-turn variants) are skipped, so each track is drawn about once per line.

import { lineColor, lineKey, type Mode, type TransitIndex, type TransitLine } from '../../../shared/transit.ts';
import { BERLIN } from '../../../shared/geo.ts';

const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320;
const KY = 110_574;

export interface LinesOptions {
  modes: Mode[];
  /** Grid cell for "already drawn" detection, metres. Points within ~1–2 cells of a drawn part count as covered. */
  cellM?: number;
  /** Douglas–Peucker tolerance, metres. */
  simplifyM?: number;
  /** Drop uncovered runs shorter than this, metres. */
  minRunM?: number;
  /** Ignore shapes used by fewer than this share of the line's busiest shape's trips (one-off diversions). */
  minShare?: number;
  /** Clip to the Berlin bounds plus this margin, degrees. */
  marginDeg?: number;
}

/** Douglas–Peucker on local metres; returns kept indices. */
export function simplify(xs: Float64Array, ys: Float64Array, tol: number): number[] {
  const n = xs.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
    const len2 = dx * dx + dy * dy;
    let best = -1, bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      let px = xs[i] - xs[a], py = ys[i] - ys[a];
      if (len2 > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        px -= t * dx; py -= t * dy;
      }
      const d = px * px + py * py;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

export function buildLines(index: TransitIndex, opts: LinesOptions): TransitLine[] {
  const cell = opts.cellM ?? 30;
  const tol = opts.simplifyM ?? 4;
  const minRun = opts.minRunM ?? 150;
  const minShare = opts.minShare ?? 0.03;
  const m = opts.marginDeg ?? 0.06;
  const b = BERLIN.bounds;
  const inBox = (lon: number, lat: number) => lon >= b.west - m && lon <= b.east + m && lat >= b.south - m && lat <= b.north + m;
  const modes = new Set(opts.modes);

  // trips per shape and per line
  const tripsPerPattern = new Uint32Array(index.patterns.length);
  for (const p of index.trips.p) tripsPerPattern[p]++;
  const groups = new Map<string, { name: string; mode: Mode; color: string; shapes: Map<number, number> }>();
  index.patterns.forEach((pat, pi) => {
    const r = index.routes[pat.r];
    if (!modes.has(r.mode) || pat.s < 0) return;
    const key = lineKey(r.mode, r.name);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { name: r.name, mode: r.mode, color: lineColor(r.name, r.mode, r.color), shapes: new Map() }));
    g.shapes.set(pat.s, (g.shapes.get(pat.s) ?? 0) + tripsPerPattern[pi]);
  });

  const lines: TransitLine[] = [];
  for (const [key, g] of groups) {
    const ranked = [...g.shapes].sort((a, b) => b[1] - a[1]);
    const top = ranked[0]?.[1] ?? 0;
    const covered = new Set<number>();
    const cellOf = (x: number, y: number) => (Math.floor(x / cell) + 4096) * 8192 + (Math.floor(y / cell) + 4096);
    const isCovered = (x: number, y: number) => {
      const cx = Math.floor(x / cell) + 4096, cy = Math.floor(y / cell) + 4096;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (covered.has((cx + i) * 8192 + cy + j)) return true;
      return false;
    };
    const paths: number[][] = [];
    for (const [s, count] of ranked) {
      if (count < top * minShare) break;
      const c = index.shapes[s].c;
      const n = c.length / 2;
      const lon = new Float64Array(n), lat = new Float64Array(n), xs = new Float64Array(n), ys = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        lon[k] = c[2 * k] / 1e5; lat[k] = c[2 * k + 1] / 1e5;
        xs[k] = (lon[k] - BERLIN.center.lon) * KX; ys[k] = (lat[k] - BERLIN.center.lat) * KY;
      }
      // Densify the coverage test: a long straight segment can pass through uncovered ground between its ends.
      const free = new Uint8Array(n);
      for (let k = 0; k < n; k++) free[k] = inBox(lon[k], lat[k]) && !isCovered(xs[k], ys[k]) ? 1 : 0;
      // runs of free points, extended by one point at each end so they join what is already drawn
      const runs: [number, number][] = [];
      for (let k = 0; k < n;) {
        if (!free[k]) { k++; continue; }
        let e = k;
        while (e + 1 < n && free[e + 1]) e++;
        runs.push([Math.max(0, k - 1), Math.min(n - 1, e + 1)]);
        k = e + 1;
      }
      for (const [a, e] of runs) {
        let len = 0;
        for (let k = a + 1; k <= e; k++) len += Math.hypot(xs[k] - xs[k - 1], ys[k] - ys[k - 1]);
        if (len < minRun) continue;
        const sx = xs.subarray(a, e + 1), sy = ys.subarray(a, e + 1);
        const kept = simplify(sx, sy, tol);
        const flat: number[] = [];
        for (const i of kept) flat.push(+lon[a + i].toFixed(5), +lat[a + i].toFixed(5));
        paths.push(flat);
      }
      // mark the whole shape as drawn
      for (let k = 0; k < n; k++) {
        covered.add(cellOf(xs[k], ys[k]));
        if (k > 0) {
          const d = Math.hypot(xs[k] - xs[k - 1], ys[k] - ys[k - 1]);
          const steps = Math.floor(d / (cell / 2));
          for (let t = 1; t < steps; t++) {
            const f = t / steps;
            covered.add(cellOf(xs[k - 1] + f * (xs[k] - xs[k - 1]), ys[k - 1] + f * (ys[k] - ys[k - 1])));
          }
        }
      }
    }
    if (paths.length) lines.push({ line: key, name: g.name, mode: g.mode, color: g.color, paths });
  }
  const order: Record<Mode, number> = { bus: 0, ferry: 1, tram: 2, rail: 3, sbahn: 4, ubahn: 5 };
  // draw order: buses at the bottom, U-Bahn on top; stable by name within a mode
  lines.sort((a, b) => order[a.mode] - order[b.mode] || a.name.localeCompare(b.name, 'de', { numeric: true }));
  return lines;
}
