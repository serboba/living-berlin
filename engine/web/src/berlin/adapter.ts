// Feed adapters: how one of Living Berlin's server feeds becomes the engine's live model (Entity / CityEvent / env).
//
// Living Boston's server ran adapters and streamed deltas over SSE. Here the server is our Cloudflare Worker, which already
// polls every upstream API on its own schedule and serves cached envelopes at /api/feeds/<id> (and a few fixed paths such
// as /api/weather and /api/clouds). The browser polls those, and each adapter maps an envelope into entities, events and
// env readings. source.ts diffs the result and feeds the engine's Live store, so layers, cards and the clock work unchanged.
//
// Add a feed: put one file in ./adapters/ whose default export is `defineAdapter({...})` (or an array of them).
// Files whose name starts with `_` are helpers and are not loaded. Never call upstream APIs from here: only /api/*.
import type { Basis, CityEvent, Entity, SourceHealth, SourceRecord } from '../../../shared/model.ts';

/** What every /api/feeds/<id> (and /api/weather, /api/clouds, ...) answers: see server/src/core/api.ts. */
export interface Envelope<T = unknown> {
  /** ms epoch of the connector's last successful poll, null if it never succeeded */
  updated: number | null;
  /** the Worker considers the data stale (failed polls, or older than a few intervals) */
  stale: boolean;
  /** last poll error, null when the last poll worked */
  error: string | null;
  data: T | null;
}

/** An env reading as an adapter emits it; `source` defaults to the adapter id and `t` to the envelope's `updated`. */
export interface EnvOut { key: string; value: unknown; t?: number; basis: Basis }

/** What one poll of an adapter produces. Anything left undefined is left as it was. */
export interface AdapterOutput {
  /** The adapter's complete set of entities: ones missing from it are dropped. Give `[]` to clear. */
  entities?: Entity[];
  /** The adapter's complete set of events: ones missing from it are dropped. */
  events?: CityEvent[];
  /** City-wide readings: weather, tide, sky. Keys are the engine's (`weather`, `radar`, `forecast`, `tide`, ...). */
  env?: EnvOut[];
}

export interface AdapterContext {
  /** Now, in ms epoch (corrected for the device clock's offset from the Worker's). */
  now: number;
  /** The previous output of this adapter (for diffs or for carrying values over when a feed is down). */
  last: AdapterOutput | null;
}

export interface FeedAdapter<D extends unknown[] = any[]> {
  /** Source id: entities carry it in `source` and it names the adapter's health entry. Stable, lowercase. */
  id: string;
  /** Our Worker's endpoints this adapter reads, polled together: `/api/feeds/<connector id>`, `/api/clouds`, ... */
  urls: string[];
  /** How often the browser polls them. The Worker caches each feed, so this costs no upstream request; match the
   *  connector's own interval (no point polling faster than the Worker refreshes). */
  intervalMs: number;
  /** Health turns "stale" when the newest data is older than this (default 3 × intervalMs, at least 2 min). */
  staleAfterMs?: number;
  /**
   * Map the envelopes (in `urls` order; null where that request failed) to the engine's model.
   * Throw or return undefined to keep the previous output (the health entry records the error).
   */
  map(feeds: { [K in keyof D]: Envelope<D[K]> | null }, ctx: AdapterContext): AdapterOutput | undefined;
  /**
   * Optional: called about once a second between polls, e.g. to dead-reckon moving things whose feed updates
   * rarely. Return entities to update (a partial set: nothing is dropped), or nothing.
   */
  tick?(ctx: AdapterContext): Entity[] | undefined;
  /** What the "Data sources" drawer shows: provider, license, docs, ... (`id` and `name` default from the adapter). */
  record?: Partial<SourceRecord> & { name: string };
}

/** Typed helper: `defineAdapter<[AircraftData]>({...})` types `feeds[0].data`. */
export const defineAdapter = <D extends unknown[]>(a: FeedAdapter<D>): FeedAdapter<D> => a;

/** The health an adapter reports (same shape the engine's server sent). */
export type AdapterHealth = SourceHealth;

// ---- small helpers shared by adapters ----------------------------------------------------------------------------

export const FT = 0.3048;
export const KT = 0.514444;
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Rounds to n decimals, passing undefined through. */
export const round = (v: number | undefined, n = 1) => (v === undefined ? undefined : Math.round(v * 10 ** n) / 10 ** n);
/** Drops undefined and null values, so the engine's `??` defaults apply. */
export const compact = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;
/** Is this envelope usable: it answered, has data, and that data is not from a failed or stale connector. */
export const fresh = <T>(e: Envelope<T> | null | undefined): e is Envelope<T> & { data: T } => !!e && e.data != null && !e.stale;
