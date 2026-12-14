// Official DWD weather warnings for Berlin (via Bright Sky; server/src/feeds/warnings.ts) → `weather-alert` events
// (layer "Weather alerts"; they show in the "what's happening" list). Warnings are city-wide here (DWD warns per
// district cell; the districts are named in the card), so they carry no point. Each warning carries its own validity,
// so it stays listed while Bright Sky is down (the Worker keeps the last answer) until it expires.
import type { CityEvent } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

/** Mirrors `Warning` / `WarningsData` in server/src/feeds/warnings.ts. */
interface Warning {
  id: string; event: string; eventDe: string | null; headline: string; description: string; instruction: string | null;
  severity: 'minor' | 'moderate' | 'severe' | 'extreme'; level: number; urgency: string | null; certainty: string | null;
  onset: string | null; expires: string | null; areas: string[];
}
interface WarningsData { warnings: Warning[]; areas: { name: string; lon: number; lat: number; level: number; events: string[] }[] }

const LEVEL = ['', 'minor', 'moderate', 'severe', 'extreme'];
const district = (a: string) => a.replace(/^Berl\. - /, '');

export default defineAdapter<[WarningsData]>({
  id: 'warnings',
  urls: ['/api/feeds/dwd-warnings'],
  intervalMs: 5 * 60e3,
  staleAfterMs: 3 * 3600e3,
  map([f], { now }) {
    if (!f?.data) return f ? { events: [] } : undefined;
    const events = f.data.warnings.flatMap((w): CityEvent[] => {
      const start = w.onset ? Date.parse(w.onset) : undefined, end = w.expires ? Date.parse(w.expires) : undefined;
      if (end && end < now) return [];
      return [{
        id: 'warnings:' + w.id, kind: 'weather-alert', source: 'warnings', basis: 'observed',
        title: `${w.event} warning (${LEVEL[w.level] ?? 'level ' + w.level})`,
        detail: [w.description, w.instruction].filter(Boolean).join('\n\n'),
        place: w.areas.length ? `Berlin: ${w.areas.map(district).join(', ')}` : 'Berlin',
        t: start ?? f.updated ?? now, start, end, expires: end,
        severity: w.level >= 3 ? 3 : w.level === 2 ? 2 : 1,
        url: 'https://www.dwd.de/DE/wetter/warnungen_gemeinden/warnWetter_node.html',
        props: { level: w.level, ...(w.urgency ? { urgency: w.urgency } : {}), ...(w.certainty ? { certainty: w.certainty } : {}) },
      }];
    });
    return { events };
  },
  record: {
    name: 'Weather warnings (DWD)', provider: 'Deutscher Wetterdienst (DWD) via Bright Sky, via the Living Berlin Worker', category: 'weather',
    docs: 'https://brightsky.dev/docs/#/operations/getAlerts', license: 'DWD: CC BY 4.0 (GeoNutzV)', dataType: 'JSON (CAP alerts)',
    updateFrequency: 'Worker polls every 10 min', limitations: 'Six sample points over Berlin; a warning lists the districts where it applies.',
  },
});
