// Small helpers shared by the nature/sky feed connectors (rivers, air, power, space, warnings).
// Files starting with "_" are not loaded as connectors by server/src/main.ts.
import { USER_AGENT } from '../core/connector.ts';

export const num = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v)) return +v;
  return null;
};
export const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET with the project User-Agent; returns the Response so callers can read headers/status (429, 403, ...). */
export async function getRaw(url: string, timeoutMs = 20_000, accept = 'application/json'): Promise<Response> {
  return fetch(url, { headers: { 'user-agent': USER_AGENT, accept }, signal: AbortSignal.timeout(timeoutMs) });
}

export async function getJsonOk<T = any>(url: string, timeoutMs = 20_000): Promise<T> {
  const r = await getRaw(url, timeoutMs);
  if (!r.ok) {
    const ra = r.headers.get('retry-after');
    throw new Error(`HTTP ${r.status} from ${new URL(url).host}${ra ? ` (retry-after ${ra})` : ''}`);
  }
  return (await r.json()) as T;
}

/** "BERLIN-MÜHLENDAMM" → "Berlin-Mühlendamm" (keeps short words such as "OP" upper case when asked). */
export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

/** Least-squares slope of (t ms, value) pairs, in value units per hour. null with fewer than 3 points. */
export function slopePerHour(pts: [number, number][]): number | null {
  if (pts.length < 3) return null;
  const n = pts.length;
  const mt = pts.reduce((s, p) => s + p[0], 0) / n;
  const mv = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0, sxx = 0;
  for (const [t, v] of pts) { sxy += (t - mt) * (v - mv); sxx += (t - mt) ** 2; }
  if (!sxx) return null;
  return (sxy / sxx) * 3_600_000;
}
