// What Living Boston's client asked its Node server for, answered without one. Each function stands in for one old
// endpoint, so the engine's call sites changed by a single line and can be pointed at a real endpoint later.
import type { CityEvent, Entity } from '../../../shared/model.ts';
import { berlin } from './source.ts';
import { transit } from './transit/feed.ts';

/** Playback of recorded frames (Living Boston: /api/history/*). Living Berlin is live-only for now: no range, no frames. */
export const HISTORY = false;

export const api = {
  /** was GET /api/sources */
  sources: async () => berlin.sources(),
  /** was GET /api/near?lat&lon&r: entities and events within r metres, nearest first, each with `d` (metres) */
  near: async (lat: number, lon: number, r: number): Promise<{ entities: (Entity & { d: number })[]; events: (CityEvent & { d: number })[] }> => berlin.near(lat, lon, r),
  /** was GET /api/predictions?stop=: departures for a station: VBB stations (stopId `vbb:<n>`) from the transit worker; others null (hides the box). */
  predictions: async (stopId: string): Promise<any[] | null> => (stopId.startsWith('vbb:') ? transit.departures(stopId.slice(4)) : null),
  history: {
    /** was GET /api/history/range */
    range: async () => ({ from: 0, to: 0, frames: 0 }),
    /** was GET /api/history/block?b= */
    block: async (_b: number): Promise<any[] | null> => null,
    /** was GET /api/history/context?t= */
    context: async (_t: number): Promise<{ env: { key: string; value: unknown }[]; obs: any[] } | null> => null,
  },
};
