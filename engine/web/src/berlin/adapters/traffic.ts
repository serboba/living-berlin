// Live traffic ("Verkehrslage") from VIZ Berlin (server/src/feeds/viz-traffic.ts) → the engine's `roadsegment` kind:
// coloured lines along the main roads (layer "Observed road speeds"), whose mean speed ratio also nudges the engine's
// ambient car density (main.ts sky(): U.uTraffic). Plus a `traffic` event per road with a jam right now (listed in "what's happening" only when 3+ sections of it are jammed).
//
// Two connectors: `viz-traffic-net` (the static network, ~18,400 directed sections with geometry, ~400 kB gzipped,
// rebuilt daily) and `viz-traffic` (one level-of-service character and one speed per section, every 3 min). They are
// polled by two adapters so the network is downloaded once every few hours, not with every update. Only the
// city-wide main roads (StEP categories I and II, ~9,000 sections) become entities: the rest would only thicken
// the lines and cost a lot of geometry for little.
import type { CityEvent, Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

/** Mirrors `TrafficNet` / `TrafficLive` in shared/traffic.ts. */
interface TrafficNet { builtAt: number; dtvYear: number; segs: { gid: number[]; cat: number[]; ff: number[]; name: number[]; dtv: number[]; path: number[][] }; linkCount: number; names: string[] }
interface TrafficLive { net: number; at: number; changedAt: number; los: string; v: number[]; counts: Record<string, number> }

const LOS: Record<string, { label: string; ratio: number }> = {
  '3': { label: 'Free flow', ratio: 0.95 }, '2': { label: 'Heavy traffic', ratio: 0.7 }, '1': { label: 'Slow, stop-and-go', ratio: 0.45 },
  '0': { label: 'Traffic jam', ratio: 0.2 }, '7': { label: 'Closed', ratio: 0.05 },
};
const CAT = ['Other road', 'Main road (category I)', 'Main road (category II)', 'Collector road (category III)', 'Local road (category IV)'];
/** Sections of these StEP categories become entities. */
const SHOW_CAT = new Set([1, 2]);

/** shared/traffic.ts decodePath (integer 1e-5° deltas) → [[lat, lon], ...], the engine's path format. */
function decode(a: number[]): [number, number][] {
  const out: [number, number][] = []; let x = 0, y = 0;
  for (let i = 0; i + 1 < a.length; i += 2) { x += a[i]; y += a[i + 1]; out.push([y / 1e5, x / 1e5]); }
  return out;
}

/** The network, decoded once per build: shared by the two adapters below. */
let net: { builtAt: number; dtvYear: number; idx: number[]; paths: Map<number, [number, number][]>; raw: TrafficNet } | null = null;
/** Per section: the LOS last seen and since when (the feed has no per-section time). */
const seen = new Map<number, { los: string; t: number }>();

const network = defineAdapter<[TrafficNet]>({
  id: 'traffic-net',
  urls: ['/api/feeds/viz-traffic-net'],
  intervalMs: 3 * 3600e3,
  staleAfterMs: 2 * 86400e3,
  map([f]) {
    if (!f?.data) return undefined;
    const d = f.data;
    if (net?.builtAt !== d.builtAt) {
      const idx: number[] = [], paths = new Map<number, [number, number][]>();
      d.segs.cat.forEach((c, i) => { if (SHOW_CAT.has(c)) { idx.push(i); paths.set(i, decode(d.segs.path[i])); } });
      net = { builtAt: d.builtAt, dtvYear: d.dtvYear, idx, paths, raw: d }; seen.clear();
    }
    return { entities: [] }; // the lines come from the live adapter
  },
  record: {
    name: 'Road network and volumes (VIZ, Geoportal Berlin)', provider: 'VIZ Berlin road sections; Geoportal Berlin "Verkehrsmengen DTVw 2023" (SenMVKU), via the Living Berlin Worker', category: 'streets',
    docs: 'https://api.viz.berlin.de/geoserver/mdh/ows', license: 'Volumes: dl-de/zero-2.0; section geometry: VIZ Berlin (terms not stated, see DATA_LICENSES.md)', dataType: 'GeoJSON → compact arrays',
    updateFrequency: 'rebuilt daily by the Worker', class: 'static', limitations: 'Only main roads (categories I and II) are drawn.',
  },
});

const live = defineAdapter<[TrafficLive]>({
  id: 'traffic',
  urls: ['/api/feeds/viz-traffic'],
  intervalMs: 90e3, // the Worker polls VIZ every 3 min; a small answer (~70 kB)
  staleAfterMs: 20 * 60e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [], events: [] } : undefined;
    const d = f.data;
    // the network has not arrived yet, or the values belong to another build of it: wait (keeps the last output)
    if (!net || net.builtAt !== d.net) return net ? undefined : { entities: [], events: [] };
    const s = net.raw.segs, entities: Entity[] = [], jams = new Map<string, { n: number; lat: number; lon: number; v: number[]; cat: number }>(), exp = now + 15 * 60e3;
    for (const i of net.idx) {
      const c = d.los[i], L = LOS[c]; if (!L) continue;
      const gid = s.gid[i], prev = seen.get(gid), t = prev && prev.los === c ? prev.t : d.changedAt;
      if (!prev || prev.los !== c) seen.set(gid, { los: c, t });
      const path = net.paths.get(i)!, mid = path[path.length >> 1], name = s.name[i] >= 0 ? net.raw.names[s.name[i]] ?? null : null, v = d.v[i];
      entities.push({
        id: 'traffic:' + gid, kind: 'roadsegment', source: 'traffic', basis: 'observed', label: name ?? CAT[s.cat[i]], lat: mid[0], lon: mid[1], t, expires: exp,
        props: { path, ratio: L.ratio, level: L.label, ...(v >= 0 ? { speedKmh: v } : {}), freeFlowKmh: s.ff[i], road: CAT[s.cat[i]], ...(s.dtv[i] ? { volume: `${s.dtv[i].toLocaleString('en-GB')} vehicles a weekday (${net.dtvYear})` } : {}) },
      });
      if (c === '0' && name) { const j = jams.get(name) ?? { n: 0, lat: mid[0], lon: mid[1], v: [], cat: s.cat[i] }; j.n++; if (v >= 0) j.v.push(v); jams.set(name, j); }
    }
    const events: CityEvent[] = [...jams].map(([name, j]) => ({
      id: 'traffic:jam:' + name, kind: 'traffic', source: 'traffic', basis: 'observed', title: `Traffic jam: ${name}`,
      detail: `${j.n} section${j.n === 1 ? '' : 's'} of ${name} jammed${j.v.length ? `, about ${Math.round(j.v.reduce((a, b) => a + b, 0) / j.v.length)} km/h` : ''}.`,
      lat: j.lat, lon: j.lon, place: name, t: d.changedAt, severity: j.n >= 3 ? 1 : 0, expires: exp, props: {},
    }));
    return { entities, events };
  },
  record: {
    name: 'Live traffic (VIZ Verkehrslage)', provider: 'Verkehrsinformationszentrale Berlin (VIZ), SenMVKU; data basis VMZ Berlin Betreibergesellschaft mbH / HERE Europe B.V., via the Living Berlin Worker', category: 'streets',
    docs: 'https://viz.berlin.de/verkehr-in-berlin/verkehrslage', license: 'Not stated (no access restrictions per the CSW record); see DATA_LICENSES.md', dataType: 'WFS CSV',
    updateFrequency: 'Worker polls every 3 min', limitations: 'Level of service per directed section, no timestamp in the feed. Main roads only. Ambient cars in the scene stay simulated.',
  },
});

export default [network, live];
