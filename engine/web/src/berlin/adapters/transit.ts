// Public transport (VBB: U-Bahn, S-Bahn, tram, bus, ferry, regional trains) → the engine's subway / lightrail /
// commuter / bus / ferry entities, plus rail, tram and ferry stations (kind `station`, with departures).
//
// Positions are not a server feed: the classic app's transit Web Worker computes them in the browser from the GTFS
// timetable, GTFS-RT delays and BVG radar fixes (see ../transit/feed.ts). This adapter polls the BVG radar envelope
// only for its health (are live positions arriving?) and hands the worker's newest snapshot to the Live store:
// the complete set on each poll, and each new snapshot (every 5 s) from tick().
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';
import { transit } from '../transit/feed.ts';

let sentSeq = -1, sentStations = -1;

export default defineAdapter<[unknown]>({
  id: 'transit',
  urls: ['/api/feeds/bvg-radar'],
  intervalMs: 30e3,
  map([f], { now }) {
    transit.start();
    // the worker has nothing yet (timetable still loading): keep what there is, report why
    if (transit.status !== 'ready' && !transit.vehicles.length) { if (transit.error) throw new Error(`timetable ${transit.status}: ${transit.error}`); return f ? { entities: [] } : undefined; }
    sentSeq = transit.seq; sentStations = transit.stationSeq; transit.extra = [];
    return { entities: [...transit.out(now), ...transit.stations] };
  },
  tick({ now }) {
    transit.start();
    const out: Entity[] = transit.seq !== sentSeq ? transit.out(now).slice() : transit.extra.slice();
    if (transit.stationSeq !== sentStations) out.push(...transit.stations);
    sentSeq = transit.seq; sentStations = transit.stationSeq; transit.extra = [];
    return out.length ? out : undefined;
  },
  record: {
    name: 'Public transport (VBB, BVG)', provider: 'VBB Verkehrsverbund Berlin-Brandenburg (GTFS, GTFS-RT), BVG (live vehicle positions)', category: 'transit',
    docs: 'https://unternehmen.vbb.de/digitale-services/datensaetze/', license: 'CC BY 4.0 (VBB)', dataType: 'GTFS + GTFS-RT (protobuf), BVG radar JSON',
    updateFrequency: 'positions every 5 s in the browser; delays and live fixes every 15 s',
    limitations: 'Positions are estimated in the browser from the timetable and live delays; vehicles with a recent BVG GPS fix are placed by it. Bus stops are not shown as stations.',
  },
});
