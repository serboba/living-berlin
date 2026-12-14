// Promise API over the transit Web Worker. Answers have the same shapes the old /api/transit/* endpoints had.
import type { LinesResponse, Mode, RoutesResponse, TripDetail } from '../../../shared/transit.ts';
import type { DeparturesResult, LineResult, SearchResults, StationsResult } from '../../../shared/transit-search.ts';
import type { TransitCall, TransitReply } from './protocol.ts';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function call<T>(msg: TransitCall): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'transit' });
    worker.onmessage = (ev: MessageEvent<TransitReply>) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data.value); else p.reject(new Error(ev.data.error));
    };
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ ...msg, id });
  });
}

export const transitApi = {
  vehicles: () => call<any>({ op: 'vehicles' }),
  routes: () => call<RoutesResponse>({ op: 'routes' }),
  lines: (modes: Mode[] = ['ubahn', 'sbahn', 'tram', 'rail', 'ferry']) => call<LinesResponse>({ op: 'lines', modes }),
  trip: (key: string) => call<TripDetail | null>({ op: 'trip', key }),
  /** Stations and lines matching q (empty q + near: stations around that point). null while the timetable loads. */
  search: (q: string, near?: [number, number]) => call<SearchResults | null>({ op: 'search', q, near }),
  /** Live departure board of a station (id from search). */
  departures: (station: number, limit = 20, horizonSec = 3600) => call<DeparturesResult | null>({ op: 'departures', station, limit, horizonSec }),
  /** A line (lineKey, e.g. "ubahn:U6"): stops per direction, vehicles on it now, route drawing. */
  line: (key: string) => call<LineResult | null>({ op: 'line', key }),
  /** Every station (grouped stop poles) with the modes serving it, for the stations layer. null while loading. */
  stations: () => call<StationsResult | null>({ op: 'stations' }),
};
