// Current Berlin weather for the HUD (server: /api/weather, DWD observations via Bright Sky).
import { getJSON, type WeatherNow } from '../core/types.ts';

const POLL_MS = 5 * 60_000;

export interface WeatherFeed {
  start(): void;
  get(): WeatherNow | null;
  /** Called whenever new data (or an error) arrives. Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
  /** Server-side status of the feed. */
  status(): { updated: number | null; stale: boolean; error: string | null };
}

export function createWeather(): WeatherFeed {
  let now: WeatherNow | null = null;
  let status = { updated: null as number | null, stale: true, error: null as string | null };
  let timer: ReturnType<typeof setInterval> | null = null;
  const listeners = new Set<() => void>();

  async function poll() {
    try {
      const r = await getJSON<{ updated: number | null; stale: boolean; error: string | null; data: WeatherNow | null }>('/api/weather');
      if (r.data) now = r.data; // keep the last good observation if the server has none
      status = { updated: r.updated, stale: r.stale, error: r.error };
    } catch (e) {
      status = { ...status, stale: true, error: String(e) };
    }
    listeners.forEach((cb) => { try { cb(); } catch (e) { console.error(e); } });
  }

  return {
    start() {
      if (timer) return;
      void poll();
      timer = setInterval(poll, POLL_MS);
    },
    get: () => now,
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    status: () => status,
  };
}
