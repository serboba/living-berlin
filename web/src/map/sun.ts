// Sun position (altitude/azimuth) for a given time and place. Low-precision solar ephemeris
// (Astronomical Almanac / NOAA simplified), accurate to ~0.1° — plenty for lighting.

export const BERLIN_LATLON: [number, number] = [52.52, 13.405];

export interface SunPosition {
  /** Degrees above the horizon (negative = below). */
  altitude: number;
  /** Degrees clockwise from north (90 = east, 180 = south, 270 = west). */
  azimuth: number;
}

const RAD = Math.PI / 180;

export function sunPosition(date: Date = new Date(), lat = BERLIN_LATLON[0], lon = BERLIN_LATLON[1]): SunPosition {
  const d = date.getTime() / 86400000 + 2440587.5 - 2451545.0; // days since J2000.0
  const L = (280.46 + 0.9856474 * d) % 360; // mean longitude
  const g = ((357.528 + 0.9856003 * d) % 360) * RAD; // mean anomaly
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const eps = (23.439 - 0.0000004 * d) * RAD; // obliquity
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24; // hours
  const ha = ((gmst * 15 + lon) * RAD - ra); // local hour angle
  const phi = lat * RAD;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.cos(phi) * Math.tan(dec) - Math.sin(phi) * Math.cos(ha));
  return { altitude: alt / RAD, azimuth: ((az / RAD) % 360 + 360) % 360 };
}
