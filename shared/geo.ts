// Berlin area of interest and small geometry helpers shared by server, tools and web.

export const BERLIN = {
  center: { lon: 13.405, lat: 52.52 },
  // lon 13.08–13.76, lat 52.34–52.68
  bounds: { west: 13.08, south: 52.34, east: 13.76, north: 52.68 },
};

const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320; // metres per degree lon at Berlin
const KY = 110_574; // metres per degree lat

export function inBerlin(lon: number, lat: number): boolean {
  const b = BERLIN.bounds;
  return lon >= b.west && lon <= b.east && lat >= b.south && lat <= b.north;
}

/** Local planar metres (east, north) — accurate enough at city scale. */
export function toXY(lon: number, lat: number): [number, number] {
  return [(lon - BERLIN.center.lon) * KX, (lat - BERLIN.center.lat) * KY];
}

export function distM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * KX;
  const dy = (lat2 - lat1) * KY;
  return Math.hypot(dx, dy);
}

/** Compass bearing in degrees (0 = north, clockwise). */
export function bearing(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dx = (lon2 - lon1) * KX;
  const dy = (lat2 - lat1) * KY;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}
