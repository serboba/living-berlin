// VBB GTFS-Realtime: TripUpdates (no vehicle positions). Normalized to per-trip-instance stop time updates.
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { getBytes, type Connector } from '../core/connector.ts';

const { transit_realtime } = GtfsRealtimeBindings;

export interface TripRT {
  canceled: boolean;
  /** Absolute predicted times (s epoch) by stop_sequence: [seq, arr|null, dep|null][] */
  stops: [number, number | null, number | null][];
}

export interface RTData {
  feedTime: number; // s epoch from the feed header
  /** key: `${tripId}|${startDate}` */
  trips: Map<string, TripRT>;
}

const toNum = (v: any): number | null => (v == null ? null : typeof v === 'number' ? v : Number(v.toString()));

export const vbbGtfsRt: Connector<RTData> = {
  id: 'vbb-gtfsrt',
  intervalMs: 30_000,
  attribution: 'Public transport: © VBB Verkehrsverbund Berlin-Brandenburg GmbH (CC BY 4.0)',
  async fetch() {
    const buf = await getBytes('https://production.gtfsrt.vbb.de/data');
    const feed = transit_realtime.FeedMessage.decode(buf);
    const trips = new Map<string, TripRT>();
    for (const e of feed.entity) {
      const tu = e.tripUpdate;
      if (!tu?.trip?.tripId) continue;
      const key = `${tu.trip.tripId}|${tu.trip.startDate ?? ''}`;
      const canceled = tu.trip.scheduleRelationship === transit_realtime.TripDescriptor.ScheduleRelationship.CANCELED;
      const stops: TripRT['stops'] = [];
      for (const u of tu.stopTimeUpdate ?? []) {
        if (u.stopSequence == null) continue;
        if (u.scheduleRelationship === transit_realtime.TripUpdate.StopTimeUpdate.ScheduleRelationship.SKIPPED) continue;
        stops.push([u.stopSequence, toNum(u.arrival?.time), toNum(u.departure?.time)]);
      }
      stops.sort((a, b) => a[0] - b[0]);
      trips.set(key, { canceled, stops });
    }
    return { feedTime: toNum(feed.header.timestamp) ?? Math.floor(Date.now() / 1000), trips };
  },
};
