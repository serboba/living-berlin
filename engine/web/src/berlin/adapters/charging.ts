// EV charging stations → the "EV charging" layer (green bolt glyphs from district scale) and a card per station:
// operator, how many cars at once, plugs, top speed, fee. From our Worker's `osm-charging` connector
// (server/src/feeds/city-charging.ts: a daily OpenStreetMap snapshot, ~2,000 stations). Occupancy is not open data.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

type ChargePoint = [number, number, string, string, number, string, number, number, string, string];
interface ChargingData { osmBase: string | null; fetchedAt: number; source: string; points: ChargePoint[] }

const speed = (kw: number) => (kw >= 150 ? 'ultra-fast' : kw >= 50 ? 'fast' : kw >= 22 ? '22 kW AC' : kw > 0 ? 'normal' : '');

function entity(p: ChargePoint, t: number): Entity {
  const [lon, lat, name, op, cap, plugs, kw, fee, access, osm] = p;
  const fast = kw >= 50;
  const rows: [string, string | null][] = [
    ['Operator', op || null],
    ['Cars at once', cap ? String(cap) : null],
    ['Plugs', plugs || null],
    ['Power', kw ? `up to ${kw} kW${speed(kw) && kw >= 50 ? ` (${speed(kw)})` : ''}` : null],
    ['Fee', fee === 1 ? 'Paid' : fee === 0 ? 'Free' : null],
    ['Access', access ? access.replace(/_/g, ' ') : null],
    ['Status', 'Live free or occupied status is not published as open data'],
  ];
  return {
    id: 'charging:' + osm, kind: 'place', source: 'charging', label: name || (op ? `${op} charging` : 'EV charging'), lat, lon, t, basis: 'observed',
    props: { kick: fast ? 'Fast EV charging' : 'EV charging', charging: { kw, cap }, readings: rows.filter(([, v]) => v).map(([n, v]) => ({ name: n, value: v! })), url: `https://www.openstreetmap.org/${{ n: 'node', w: 'way', r: 'relation' }[osm[0]] ?? 'node'}/${osm.slice(1)}` },
  };
}

let stamp: number | null = null, cached: Entity[] = [];
export default defineAdapter<[ChargingData]>({
  id: 'charging',
  urls: ['/api/feeds/osm-charging'],
  intervalMs: 60 * 60e3, // a daily snapshot
  staleAfterMs: 3 * 86400e3,
  map([f], { now }) {
    if (!f?.data) return undefined;
    if (f.updated !== stamp) { stamp = f.updated; const t = f.data.fetchedAt || now; cached = f.data.points.map((p) => entity(p, t)); }
    return { entities: cached };
  },
});
