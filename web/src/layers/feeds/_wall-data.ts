// One shared poll of /api/feeds/berlin-wall for the Wall layers (wall.ts, wall-sectors.ts, wall-pieces.ts): the payload
// carries the 1989 course, memorials, the sectors and crossings (`divided`) and the surviving pieces (`pieces`). It is
// fetched the first time any of these layers is switched on, then every 6 h (the server rebuilds it weekly).
import type { WallData } from '../../../../server/src/feeds/berlin-wall.ts';
import { poller, type Api } from './_city.ts';

const POLL_MS = 6 * 3600_000;
let started = false;
let last: Api<WallData> | null = null;
const subs = new Set<(r: Api<WallData>) => void>();

/** Subscribe to the payload (called at once if it is already here). Starts the shared poll. */
export function wallData(cb: (r: Api<WallData>) => void): void {
  subs.add(cb);
  if (last) cb(last);
  if (!started) {
    started = true;
    poller<WallData>('/api/feeds/berlin-wall', POLL_MS, (r) => { last = r; subs.forEach((f) => f(r)); });
  }
}

/** Cross-layer hints: the Wall layer hides its remnant/watchtower memorial dots while the Wall pieces layer shows them,
 *  and the memorials at a crossing while the sectors layer shows the crossing markers. */
export const wallShared = { piecesVisible: false, sectorsVisible: false };
