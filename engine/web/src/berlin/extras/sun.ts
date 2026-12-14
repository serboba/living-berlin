// The sun for the viewpoints: the classic map's sunrise / sunset / golden-hour words (web/src/ui/tour-data.ts, from the
// same ephemeris that lights the classic map, web/src/map/sun.ts) and where on the horizon the sun goes down, so a
// viewpoint can say "sets in the west-southwest" and the camera can turn to face it.
import { crossings, sunStatus, type SunStatus } from '../../../../../web/src/ui/tour-data.ts';
import { sunPosition } from '../../../../../web/src/map/sun.ts';

export { sunStatus, type SunStatus };

const POINTS = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
/** A compass bearing in words, to 16 points. */
export const compass16 = (deg: number) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

/** The next sunset after `now` (or the one in progress, up to 40 min ago) at a place: its time and azimuth. */
export function nextSunset(now: number, lat: number, lon: number): { t: number; azimuth: number } | null {
  const s = crossings(now - 40 * 60e3, now + 36 * 3600e3, -0.833, lat, lon).find((x) => !x.rising);
  return s ? { t: s.t, azimuth: sunPosition(new Date(s.t), lat, lon).azimuth } : null;
}
