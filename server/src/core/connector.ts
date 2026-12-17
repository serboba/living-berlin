// Connector contract (CLAUDE.md §3) and the runner that polls each one on its own interval.
// One connector failing never affects the others: its layer keeps the last good data and is marked stale.

export const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/living-berlin)';

export interface Connector<T = unknown> {
  id: string; // e.g. "vbb-gtfsrt"
  intervalMs: number; // polling interval
  attribution: string; // shown in the credits panel
  /** pull + normalize. `prev` is the last good data (restored from storage after a restart), for feeds that extend it. */
  fetch(prev?: T | null): Promise<T>;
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

export function newState<T>(c: Connector<T>): ConnectorState<T> {
  return { id: c.id, attribution: c.attribution, intervalMs: c.intervalMs, data: null, updated: null, lastError: null, lastErrorAt: null };
}

/** Fetch once into the state. Never throws: a failure keeps the last good data and records the error. */
export async function tick<T>(c: Connector<T>, s: ConnectorState<T>): Promise<void> {
  const t0 = Date.now();
  try {
    s.data = await c.fetch(s.data);
    s.updated = Date.now();
    s.lastError = null;
    console.log(`[${c.id}] ok in ${Date.now() - t0} ms`);
  } catch (e) {
    s.lastError = e instanceof Error ? e.message : String(e);
    s.lastErrorAt = Date.now();
    console.warn(`[${c.id}] failed: ${s.lastError}`);
  }
}

export function statusOf(states: Iterable<ConnectorState>) {
  return [...states].map((s) => ({ id: s.id, attribution: s.attribution, updated: s.updated, stale: isStale(s), error: s.lastError }));
}

export class Runner {
  states = new Map<string, ConnectorState>();
  private timers: ReturnType<typeof setInterval>[] = [];

  add<T>(c: Connector<T>): ConnectorState<T> {
    const s = newState(c);
    this.states.set(c.id, s as ConnectorState);
    const run = () => tick(c, s);
    void run();
    this.timers.push(setInterval(run, c.intervalMs));
    return s;
  }

  stop() { this.timers.forEach(clearInterval); }

  status() { return statusOf(this.states.values()); }
}

// Some APIs (Bright Sky with format=plain) refuse clients that don't accept compression; the Workers runtime only
// sends Accept-Encoding when asked. Both Node and Workers decompress the response transparently.
export async function getJson<T = any>(url: string, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'accept-encoding': 'gzip, br' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return (await res.json()) as T;
}

export async function getBytes(url: string, timeoutMs = 30_000): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip, br' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return new Uint8Array(await res.arrayBuffer());
}
