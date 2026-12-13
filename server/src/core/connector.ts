// Connector contract (CLAUDE.md §3) and the runner that polls each one on its own interval.
// One connector failing never affects the others: its layer keeps the last good data and is marked stale.

export const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental)';

export interface Connector<T = unknown> {
  id: string; // e.g. "vbb-gtfsrt"
  intervalMs: number; // polling interval
  attribution: string; // shown in the credits panel
  fetch(): Promise<T>; // pull + normalize
}

export interface ConnectorState<T = unknown> {
  id: string;
  attribution: string;
  intervalMs: number;
  data: T | null;
  updated: number | null; // ms epoch of the last successful fetch
  lastError: string | null;
  lastErrorAt: number | null;
}

export function isStale(s: ConnectorState): boolean {
  return !s.updated || Date.now() - s.updated > s.intervalMs * 3 + 30_000;
}

export class Runner {
  states = new Map<string, ConnectorState>();
  private timers: NodeJS.Timeout[] = [];

  add<T>(c: Connector<T>): ConnectorState<T> {
    const s: ConnectorState<T> = { id: c.id, attribution: c.attribution, intervalMs: c.intervalMs, data: null, updated: null, lastError: null, lastErrorAt: null };
    this.states.set(c.id, s as ConnectorState);
    const tick = async () => {
      const t0 = Date.now();
      try {
        s.data = await c.fetch();
        s.updated = Date.now();
        s.lastError = null;
        console.log(`[${c.id}] ok in ${Date.now() - t0} ms`);
      } catch (e) {
        s.lastError = e instanceof Error ? e.message : String(e);
        s.lastErrorAt = Date.now();
        console.warn(`[${c.id}] failed: ${s.lastError}`);
      }
    };
    void tick();
    this.timers.push(setInterval(tick, c.intervalMs));
    return s;
  }

  stop() { this.timers.forEach(clearInterval); }

  status() {
    return [...this.states.values()].map((s) => ({
      id: s.id,
      attribution: s.attribution,
      updated: s.updated,
      stale: isStale(s),
      error: s.lastError,
    }));
  }
}

export async function getJson<T = any>(url: string, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return (await res.json()) as T;
}

export async function getBytes(url: string, timeoutMs = 30_000): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return new Uint8Array(await res.arrayBuffer());
}
