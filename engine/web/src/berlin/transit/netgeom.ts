// Geometry for the engine's transit map: route polylines deduplicated, ribbons with mitred joins, line badge
// positions along the lines and the screen-space declutter that places them. Pure (no three.js, no DOM), so the
// behaviour is unit-tested (tests/transit-map.test.ts). Coordinates are the engine's metric frame (x east, z south).

/** One polyline: flat [x, z, x, z, ...] plus a height and an "underground" flag per point. */
export interface Poly { xz: Float32Array; y: Float32Array; under: Uint8Array }

/**
 * Drops polylines that run along one already kept (the two directions of a route, or several GTFS routes of one line,
 * are near-identical): a polyline goes when at least `share` of its sample points lie within `tol` metres of a kept
 * one. Longest first, so the most complete drawing of a line survives.
 */
export function dedupePolylines<T extends { xz: Float32Array }>(polys: T[], tol = 18, share = 0.9): T[] {
  const cell = tol * 2, grid = new Map<string, [number, number, number, number][]>(), kept: T[] = [];
  const key = (x: number, z: number) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const near = (x: number, z: number) => {
    const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [ax, az, bx, bz] of grid.get(`${cx + i},${cz + j}`) ?? []) {
      const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      if (Math.hypot(ax + dx * t - x, az + dz * t - z) <= tol) return true;
    }
    return false;
  };
  const len = (p: T) => { let s = 0; for (let i = 2; i < p.xz.length; i += 2) s += Math.hypot(p.xz[i] - p.xz[i - 2], p.xz[i + 1] - p.xz[i - 1]); return s; };
  for (const p of [...polys].sort((a, b) => len(b) - len(a))) {
    const n = p.xz.length / 2; if (n < 2) continue;
    // samples every ~tol metres along the polyline
    let hit = 0, tot = 0;
    for (let i = 0; i < n - 1; i++) {
      const ax = p.xz[i * 2], az = p.xz[i * 2 + 1], bx = p.xz[i * 2 + 2], bz = p.xz[i * 2 + 3], k = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / tol));
      for (let s = 0; s < k; s++) { tot++; if (near(ax + ((bx - ax) * s) / k, az + ((bz - az) * s) / k)) hit++; }
    }
    if (tot && hit / tot >= share) continue;
    kept.push(p);
    for (let i = 0; i < n - 1; i++) {
      const seg: [number, number, number, number] = [p.xz[i * 2], p.xz[i * 2 + 1], p.xz[i * 2 + 2], p.xz[i * 2 + 3]];
      // register the segment in every cell it touches (segments are short: GTFS shapes)
      const k = Math.max(1, Math.ceil(Math.hypot(seg[2] - seg[0], seg[3] - seg[1]) / cell));
      const seen = new Set<string>();
      for (let s = 0; s <= k; s++) { const c = key(seg[0] + ((seg[2] - seg[0]) * s) / k, seg[1] + ((seg[3] - seg[1]) * s) / k); if (seen.has(c)) continue; seen.add(c); const a = grid.get(c); if (a) a.push(seg); else grid.set(c, [seg]); }
    }
  }
  return kept;
}

/** Ribbon vertex data for a set of polylines: two vertices per point, joined by a mitre (clamped at sharp corners). */
export interface Ribbon {
  /** x, y, z per vertex */ pos: Float32Array;
  /** mitre direction (x, z) scaled by the mitre length, and the side (-1 or 1), per vertex */ nrm: Float32Array;
  /** metres along the polyline, per vertex */ s: Float32Array;
  /** per vertex: 1 where the point is underground */ under: Float32Array;
  /** index of the polyline each vertex belongs to */ poly: Uint32Array;
  index: Uint32Array;
}
export function ribbon(polys: Poly[], maxMitre = 2.5): Ribbon {
  let nv = 0, ni = 0; for (const p of polys) { const n = p.xz.length / 2; if (n >= 2) { nv += n * 2; ni += (n - 1) * 6; } }
  const pos = new Float32Array(nv * 3), nrm = new Float32Array(nv * 3), s = new Float32Array(nv), under = new Float32Array(nv), poly = new Uint32Array(nv), index = new Uint32Array(ni);
  let v = 0, ii = 0;
  polys.forEach((p, pi) => {
    const n = p.xz.length / 2; if (n < 2) return;
    let dist = 0; const v0 = v;
    for (let i = 0; i < n; i++) {
      const x = p.xz[i * 2], z = p.xz[i * 2 + 1];
      if (i > 0) dist += Math.hypot(x - p.xz[i * 2 - 2], z - p.xz[i * 2 - 1]);
      // unit directions of the segments before and after the point
      const pi0 = Math.max(0, i - 1), pi1 = Math.min(n - 1, i + 1);
      let ax = x - p.xz[pi0 * 2], az = z - p.xz[pi0 * 2 + 1], bx = p.xz[pi1 * 2] - x, bz = p.xz[pi1 * 2 + 1] - z;
      let la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la < 1e-6) { ax = bx; az = bz; la = lb; } if (lb < 1e-6) { bx = ax; bz = az; lb = la; }
      if (la < 1e-6) { ax = bx = 1; az = bz = 0; la = lb = 1; }
      ax /= la; az /= la; bx /= lb; bz /= lb;
      // normals (left of travel) and the mitre between them
      const nax = -az, naz = ax, nbx = -bz, nbz = bx; let mx = nax + nbx, mz = naz + nbz; const ml = Math.hypot(mx, mz);
      if (ml < 1e-4) { mx = nbx; mz = nbz; } else { mx /= ml; mz /= ml; }
      const k = Math.min(maxMitre, 1 / Math.max(1e-3, mx * nbx + mz * nbz));
      for (const side of [-1, 1]) {
        pos[v * 3] = x; pos[v * 3 + 1] = p.y[i]; pos[v * 3 + 2] = z;
        nrm[v * 3] = mx * k; nrm[v * 3 + 1] = mz * k; nrm[v * 3 + 2] = side;
        s[v] = dist; under[v] = p.under[i]; poly[v] = pi; v++;
      }
    }
    for (let i = 0; i < n - 1; i++) { const a = v0 + i * 2; index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], ii); ii += 6; }
  });
  return { pos, nrm, s, under, poly, index };
}

/** A line badge (U2, S7, M10, 142 ...) at a point along its line. */
export interface Badge { x: number; z: number; text: string; line: string; mode: string; color: string; prio: number }
/** Metres between badges along a line, and their priority, per mode (the classic app's values). */
export const BADGE_EVERY: Record<string, number> = { ubahn: 1600, sbahn: 2200, rail: 3500, tram: 1100, bus: 900, ferry: 1500 };
export const BADGE_PRIO: Record<string, number> = { ubahn: 90, sbahn: 80, rail: 50, tram: 60, bus: 30, ferry: 40 };

/** Badge candidates spread evenly along each polyline (none on stubs shorter than `minLen`). */
export function badgeCandidates(lines: { xz: Float32Array; text: string; line: string; mode: string; color: string }[], minLen = 350): Badge[] {
  const out: Badge[] = [];
  for (const d of lines) {
    const p = d.xz, n = p.length / 2; if (n < 2) continue;
    const seg = [0]; let total = 0;
    for (let k = 1; k < n; k++) { total += Math.hypot(p[2 * k] - p[2 * k - 2], p[2 * k + 1] - p[2 * k - 1]); seg.push(total); }
    if (total < minLen) continue;
    const count = Math.max(1, Math.round(total / (BADGE_EVERY[d.mode] ?? 1500)));
    let k = 0;
    for (let i = 0; i < count; i++) {
      const at = ((i + 0.5) * total) / count;
      while (k < n - 2 && seg[k + 1] < at) k++;
      const f = seg[k + 1] > seg[k] ? (at - seg[k]) / (seg[k + 1] - seg[k]) : 0;
      out.push({ x: p[2 * k] + f * (p[2 * k + 2] - p[2 * k]), z: p[2 * k + 1] + f * (p[2 * k + 3] - p[2 * k + 1]), text: d.text, line: d.line, mode: d.mode, color: d.color, prio: (BADGE_PRIO[d.mode] ?? 40) + (i === 0 ? 5 : 0) });
    }
  }
  return out;
}

/** Something to place on screen: its centre in pixels, half size, priority and the line it belongs to (if any). */
export interface ScreenItem { x: number; y: number; hw: number; hh: number; prio: number; line?: string }
/**
 * Greedy screen-space declutter: highest priority first, each item only if its box overlaps nothing placed (nor any
 * `taken` box), and an item of the same line no closer than `sameLine` px to another of that line. Returns the indices
 * of the placed items, in placement order.
 */
export function declutter(items: ScreenItem[], opts: { W: number; H: number; taken?: [number, number, number, number][]; sameLine?: number; pad?: number; max?: number }): number[] {
  const CELL = 48, grid = new Map<number, [number, number, number, number][]>(), pad = opts.pad ?? 2, same = opts.sameLine ?? 140, max = opts.max ?? Infinity;
  const put = (r: [number, number, number, number]) => { for (let gx = Math.floor(r[0] / CELL); gx <= Math.floor(r[2] / CELL); gx++) for (let gy = Math.floor(r[1] / CELL); gy <= Math.floor(r[3] / CELL); gy++) { const k = gx * 4096 + gy; const c = grid.get(k); if (c) c.push(r); else grid.set(k, [r]); } };
  const hits = (r: [number, number, number, number]) => { for (let gx = Math.floor(r[0] / CELL); gx <= Math.floor(r[2] / CELL); gx++) for (let gy = Math.floor(r[1] / CELL); gy <= Math.floor(r[3] / CELL); gy++) for (const q of grid.get(gx * 4096 + gy) ?? []) if (r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]) return true; return false; };
  for (const t of opts.taken ?? []) put(t);
  const order = items.map((_, i) => i).sort((a, b) => items[b].prio - items[a].prio || a - b);
  const byLine = new Map<string, [number, number][]>(), out: number[] = [];
  for (const i of order) {
    if (out.length >= max) break;
    const b = items[i];
    if (b.x < -b.hw || b.y < -b.hh || b.x > opts.W + b.hw || b.y > opts.H + b.hh) continue;
    const mine = b.line ? byLine.get(b.line) : undefined;
    if (mine && mine.some(([x, y]) => Math.abs(x - b.x) < same && Math.abs(y - b.y) < same)) continue;
    const r: [number, number, number, number] = [b.x - b.hw - pad, b.y - b.hh - pad, b.x + b.hw + pad, b.y + b.hh + pad];
    if (hits(r)) continue;
    put(r); out.push(i);
    if (b.line) { if (mine) mine.push([b.x, b.y]); else byLine.set(b.line, [[b.x, b.y]]); }
  }
  return out;
}
