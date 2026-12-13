// Promise API over the transit Web Worker. Answers have the same shapes the old /api/transit/* endpoints had.
import type { LinesResponse, Mode, RoutesResponse, TripDetail } from '../../../shared/transit.ts';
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
};
