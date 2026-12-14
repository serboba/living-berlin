// Crewed space stations over Berlin: CelesTrak orbital elements (our Worker's `celestrak` connector,
// server/src/feeds/space.ts) → `satellite-pass` events for every pass of the ISS and China's Tiangong (CSS) in the next
// 24 hours that climbs at least 10° (layer "Sky & satellites"; listed in "what's happening" when it can be seen with
// the naked eye, and while it is overhead). Positions are propagated here with SGP4 (feeds/orbits.ts).
//
// Not mapped: the ~150 bright "visual" satellites (no place on the ground to put them; the engine's `satellite` kind is
// a ground medallion) and the ISS's live ground track, which is over Berlin only during a pass.
import type { CityEvent } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';
import { compass, passes, satrecOf } from '../feeds/orbits.ts';

/** Mirrors `SpaceData` in server/src/feeds/space.ts (the fields used here). */
interface SpaceData { sats: { name: string; norad: number; line1: string; line2: string; group: string }[]; blocked: string | null }

const STATIONS: Record<number, string> = { 25544: 'ISS', 48274: 'Tiangong' };
const hm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

export default defineAdapter<[SpaceData]>({
  id: 'space',
  urls: ['/api/feeds/celestrak'],
  intervalMs: 20 * 60e3, // elements change at most every 2 h; this re-plans the passes
  staleAfterMs: 8 * 3600e3,
  map([f], { now }) {
    if (!f?.data) return f ? { events: [] } : undefined;
    const events: CityEvent[] = [];
    for (const s of f.data.sats) {
      const name = STATIONS[s.norad]; if (!name) continue;
      const rec = satrecOf(s.line1, s.line2); if (!rec) continue;
      for (const p of passes(rec, now, 24, 10)) {
        const el = Math.round(p.maxEl);
        events.push({
          id: `space:${s.norad}:${Math.round(p.max / 120e3)}`, kind: 'satellite-pass', source: 'space', basis: 'estimated',
          title: p.visible ? `${name} visible over Berlin, up to ${el}°` : `${name} passes over Berlin (not visible)`,
          detail: `Rises in the ${compass(p.riseAz)} at ${hm(p.rise)}, highest ${el}° in the ${compass(p.maxAz)} at ${hm(p.max)}, sets in the ${compass(p.setAz)} at ${hm(p.set)}.` +
            (p.visible ? ' Look for a steady bright point moving across the sky in a few minutes.' : ' It stays in the Earth\'s shadow or the sky is too bright to see it.'),
          place: 'Sky over Berlin', t: f.updated ?? now, start: p.rise, end: p.set, expires: p.set,
          severity: p.visible ? 1 : 0, url: `https://www.heavens-above.com/PassSummary.aspx?satid=${s.norad}&lat=52.52&lng=13.405&alt=40&tz=CET`,
          props: { satellite: s.name, highest: `${el}°`, visible: p.visible ? 'yes' : 'no' },
        });
      }
    }
    return { events };
  },
  record: {
    name: 'Space stations overhead (CelesTrak)', provider: 'CelesTrak (T.S. Kelso) GP elements, via the Living Berlin Worker; passes computed in the browser (SGP4, satellite.js)', category: 'sky',
    docs: 'https://celestrak.org/NORAD/documentation/gp-data-formats.php', license: 'No formal licence; public orbital data (ISS fallback: wheretheiss.at)', dataType: 'TLE',
    updateFrequency: 'elements at most every 2 h', limitations: 'Predicted passes for central Berlin; times can shift by a minute as new elements arrive.',
  },
});
