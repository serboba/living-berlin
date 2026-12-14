// Messages between the transit layer and its Web Worker (engine.worker.ts).
import type { Mode } from '../../../shared/transit.ts';

export type TransitStatus = 'loading' | 'building' | 'ready' | 'error';

export interface RealtimeMeta {
  updated: number | null;
  stale: boolean;
  error: string | null;
  feedTime: number | null;
  trips: number;
}

export type TransitRequest =
  | { id: number; op: 'vehicles' }
  | { id: number; op: 'routes' }
  | { id: number; op: 'lines'; modes: Mode[] }
  | { id: number; op: 'trip'; key: string }
  // search (shared/transit-search.ts)
  | { id: number; op: 'search'; q: string; near?: [number, number] }
  | { id: number; op: 'departures'; station: number; limit?: number; horizonSec?: number }
  | { id: number; op: 'line'; key: string }
  | { id: number; op: 'stations' };

export type TransitReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

type Distribute<T> = T extends { id: number } ? Omit<T, 'id'> : never;
export type TransitCall = Distribute<TransitRequest>;
