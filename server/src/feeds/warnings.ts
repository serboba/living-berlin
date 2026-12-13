// Official DWD weather warnings for Berlin via Bright Sky (https://brightsky.dev/docs/#/operations/getAlerts).
// DWD content is CC BY 4.0. DWD issues warnings per "warn cell" (Berlin has several, e.g. "Berl. - Mitte",
// "Berl. - Köpenick"), so we ask Bright Sky for six points spread over the city every 10 minutes and merge the alerts.
import type { Connector } from '../core/connector.ts';
import { getJsonOk, num, sleep, str } from './_nature-util.ts';

/** Sample points: city centre plus five outer districts (lon, lat). */
export const WARN_POINTS: [string, number, number][] = [
  ['Mitte', 13.405, 52.52],
  ['Spandau', 13.2, 52.535],
  ['Reinickendorf', 13.3, 52.6],
  ['Marzahn-Hellersdorf', 13.58, 52.53],
  ['Köpenick', 13.6, 52.43],
  ['Steglitz-Zehlendorf', 13.24, 52.43],
];

export type Severity = 'minor' | 'moderate' | 'severe' | 'extreme';
export const SEVERITY_LEVEL: Record<Severity, number> = { minor: 1, moderate: 2, severe: 3, extreme: 4 };

export interface Warning {
  id: string;
  event: string; // "Frost" (English, sentence case)
  eventDe: string | null; // "FROST"
  headline: string;
  description: string; // plain text
  instruction: string | null;
  severity: Severity;
  level: number; // 1 (minor) .. 4 (extreme)
  urgency: string | null;
  certainty: string | null;
  onset: string | null; // ISO
  expires: string | null; // ISO
  /** Warn-cell names where this warning applies (from the sampled points). */
  areas: string[];
}

export interface WarnArea { name: string; cell: number | null; lon: number; lat: number; level: number; events: string[] }

export interface WarningsData { warnings: Warning[]; areas: WarnArea[] }

const plain = (s: unknown): string => (str(s) ?? '').replace(/<[^>]+>/g, '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
const sentence = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s);
const iso = (s: unknown) => { const t = Date.parse(String(s)); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

/** Merge Bright Sky /alerts responses (one per sample point) into distinct, unexpired warnings. */
export function mergeAlerts(responses: { point: [string, number, number]; json: any }[], nowMs = Date.now()): WarningsData {
  const byId = new Map<string, Warning>();
  const areas: WarnArea[] = [];
  for (const { point, json } of responses) {
    const loc = json?.location;
    const name = str(loc?.name) ?? point[0];
    const area: WarnArea = { name, cell: num(loc?.warn_cell_id), lon: point[1], lat: point[2], level: 0, events: [] };
    for (const a of Array.isArray(json?.alerts) ? json.alerts : []) {
      if (a?.status && a.status !== 'actual') continue;
      const expires = iso(a?.expires);
      if (expires && Date.parse(expires) <= nowMs) continue;
      const sev = (['minor', 'moderate', 'severe', 'extreme'] as const).find((s) => s === a?.severity) ?? 'minor';
      const id = String(a?.alert_id ?? a?.id);
      const event = sentence(str(a?.event_en) ?? str(a?.event_de) ?? 'Weather warning');
      let w = byId.get(id);
      if (!w) {
        w = {
          id,
          event,
          eventDe: str(a?.event_de),
          headline: str(a?.headline_en) ?? str(a?.headline_de) ?? event,
          description: plain(a?.description_en) || plain(a?.description_de),
          instruction: plain(a?.instruction_en) || plain(a?.instruction_de) || null,
          severity: sev,
          level: SEVERITY_LEVEL[sev],
          urgency: str(a?.urgency),
          certainty: str(a?.certainty),
          onset: iso(a?.onset),
          expires,
          areas: [],
        };
        byId.set(id, w);
      }
      if (!w.areas.includes(name)) w.areas.push(name);
      area.level = Math.max(area.level, w.level);
      if (!area.events.includes(event)) area.events.push(event);
    }
    if (!areas.some((x) => x.name === area.name)) areas.push(area);
  }
  const warnings = [...byId.values()].sort((a, b) => b.level - a.level || String(a.onset).localeCompare(String(b.onset)));
  return { warnings, areas };
}

const dwdWarnings: Connector<WarningsData> = {
  id: 'dwd-warnings',
  intervalMs: 10 * 60_000,
  attribution: 'Weather warnings: © Deutscher Wetterdienst (DWD), CC BY 4.0, via Bright Sky',
  async fetch() {
    const responses: { point: [string, number, number]; json: any }[] = [];
    let lastErr: unknown = null;
    for (const p of WARN_POINTS) {
      try {
        responses.push({ point: p, json: await getJsonOk(`https://api.brightsky.dev/alerts?lat=${p[2]}&lon=${p[1]}`) });
      } catch (e) {
        lastErr = e;
      }
      await sleep(200);
    }
    if (!responses.length) throw lastErr instanceof Error ? lastErr : new Error('no Bright Sky alerts response');
    return mergeAlerts(responses);
  },
};

export default dwdWarnings;
