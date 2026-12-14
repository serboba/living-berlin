// Pure helpers of the "Wall walk" planner (wall-pieces.ts), DOM-free so they can be unit tested.
export interface Stop { id: string; name: string; lon: number; lat: number }

const KX = 111_320 * Math.cos(52.5 * Math.PI / 180), KY = 111_320;
export const dist = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => Math.hypot((a.lon - b.lon) * KX, (a.lat - b.lat) * KY);

/** Visit order: nearest neighbour from the start point (good enough for a handful of stops). */
export function orderStops<T extends Stop>(start: { lon: number; lat: number }, stops: T[]): T[] {
  const left = [...stops];
  const out: T[] = [];
  let at = start;
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((s, i) => { const d = dist(at, s); if (d < bd) { bd = d; bi = i; } });
    at = left.splice(bi, 1)[0];
    out.push(at as T);
  }
  return out;
}

/** Straight-line length of start → stops (m) and walking minutes at 4.8 km/h (80 m/min). */
export function walkLength(start: { lon: number; lat: number }, stops: Stop[]): { m: number; min: number } {
  let m = 0, at = start;
  for (const s of stops) { m += dist(at, s); at = s; }
  return { m: Math.round(m), min: Math.round(m / 80) };
}

const ll = (p: { lon: number; lat: number }) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

/** Google Maps walking directions (origin, destination, up to 9 waypoints; extra stops are dropped). */
export function googleMapsUrl(start: { lon: number; lat: number }, stops: Stop[]): string {
  const s = stops.slice(0, 10);
  const dest = s[s.length - 1];
  const via = s.slice(0, -1);
  const q = new URLSearchParams({ api: '1', origin: ll(start), destination: ll(dest), travelmode: 'walking' });
  if (via.length) q.set('waypoints', via.map(ll).join('|'));
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/** GraphHopper Maps (OpenStreetMap data), on foot, all points in order. */
export function graphHopperUrl(start: { lon: number; lat: number }, stops: Stop[]): string {
  const pts = [start, ...stops].map((p) => `point=${encodeURIComponent(ll(p))}`).join('&');
  return `https://graphhopper.com/maps/?${pts}&profile=foot`;
}
