// GTFS-RT trip updates in memory, plus the compact wire format sent to browsers.
// The browser computes vehicle positions itself (web/src/transit/), so it only needs the predictions near "now":
// for each trip, the stop updates from ~15 min ago to ~20 min ahead plus the one just before that window.
// That is ~40 KB gzipped every 30 s instead of ~700 KB for the whole feed. A trip's full update list is served
// separately when someone opens its card.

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

/** Wire format: times are deltas (s) from the previous known time in the trip, starting at feedTime. */
export interface RTWire {
  feedTime: number;
  from: number; // window start (s epoch)
  to: number; // window end (s epoch)
  trips: [key: string, canceled: 0 | 1, flat: (number | null)[]][];
}

export const RT_BEHIND_S = 15 * 60;
export const RT_AHEAD_S = 20 * 60;

function encodeStops(stops: TripRT['stops'], base: number): (number | null)[] {
  let prev = base;
  const flat: (number | null)[] = [];
  for (const [q, a, d] of stops) {
    flat.push(q, a == null ? null : a - prev);
    if (a != null) prev = a;
    flat.push(d == null ? null : d - prev);
    if (d != null) prev = d;
  }
  return flat;
}

function decodeStops(flat: (number | null)[], base: number): TripRT['stops'] {
  const out: TripRT['stops'] = [];
  let prev = base;
  for (let i = 0; i + 2 < flat.length; i += 3) {
    const a = flat[i + 1] == null ? null : (prev += flat[i + 1] as number);
    const d = flat[i + 2] == null ? null : (prev += flat[i + 2] as number);
    out.push([flat[i] as number, a, d]);
  }
  return out;
}

const timeOf = (s: TripRT['stops'][number]) => s[2] ?? s[1];

/** The predictions a browser needs to place vehicles between `nowS - RT_BEHIND_S` and `nowS + RT_AHEAD_S`. */
export function encodeRtWindow(rt: RTData, nowS: number): RTWire {
  const from = nowS - RT_BEHIND_S, to = nowS + RT_AHEAD_S;
  const trips: RTWire['trips'] = [];
  for (const [key, v] of rt.trips) {
    const st = v.stops;
    if (!st.length) { if (v.canceled) trips.push([key, 1, []]); continue; }
    let i0 = st.findIndex((x) => (timeOf(x) ?? -Infinity) >= from);
    if (i0 < 0) { if (!v.canceled) continue; i0 = st.length - 1; } // trip finished before the window
    i0 = Math.max(0, i0 - 1);
    if (!v.canceled && (st[i0][1] ?? st[i0][2] ?? 0) > to + 600) continue; // starts well after the window
    let i1 = st.findIndex((x) => (x[1] ?? x[2] ?? -Infinity) > to);
    if (i1 < 0) i1 = st.length;
    trips.push([key, v.canceled ? 1 : 0, encodeStops(st.slice(i0, Math.max(i1, i0 + 1)), rt.feedTime)]);
  }
  return { feedTime: rt.feedTime, from, to, trips };
}

export function decodeRt(w: RTWire): RTData {
  const trips = new Map<string, TripRT>();
  for (const [key, canceled, flat] of w.trips) trips.set(key, { canceled: canceled === 1, stops: decodeStops(flat, w.feedTime) });
  return { feedTime: w.feedTime, trips };
}

/** One trip's full update list (for the trip card). */
export function encodeTrip(rt: RTData, key: string): { feedTime: number; canceled: 0 | 1; flat: (number | null)[] } | null {
  const v = rt.trips.get(key);
  return v ? { feedTime: rt.feedTime, canceled: v.canceled ? 1 : 0, flat: encodeStops(v.stops, rt.feedTime) } : null;
}

export function decodeTrip(t: { feedTime: number; canceled: 0 | 1; flat: (number | null)[] }): TripRT {
  return { canceled: t.canceled === 1, stops: decodeStops(t.flat, t.feedTime) };
}
