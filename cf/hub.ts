// The Hub Durable Object: one instance polls every connector on its own interval (alarms), keeps the latest data in
// memory, persists the slow-changing snapshots in its SQLite storage, and answers the JSON API (server/src/core/api.ts).
// It only works while someone is watching: after IDLE_MS without API requests it stops scheduling alarms, and the next
// request wakes it (serving the last persisted data at once while fresh data is fetched).
import { DurableObject } from 'cloudflare:workers';
import { newState, tick, type Connector, type ConnectorState } from '../server/src/core/connector.ts';
import { allConnectors } from '../server/src/core/all-connectors.ts';
import { handleApi } from '../server/src/core/api.ts';
import { setStoreBackend } from '../server/src/core/store.ts';
import type { Env } from './env.ts';

const IDLE_MS = 10 * 60_000;
/** Connectors polled at least this rarely are persisted, so a woken Hub can serve them immediately. */
const PERSIST_MIN_INTERVAL_MS = 60_000;
/** SQLite rows are capped at 2 MB; text is split into chunks well below that (UTF-8 can be 3 bytes per char). */
const CHUNK_CHARS = 500_000;
export const INDEX_URL = '/data/transit-index.json.gz';

export class Hub extends DurableObject<Env> {
  private connectors: Connector<any>[];
  private states = new Map<string, ConnectorState>();
  private nextDue = new Map<string, number>();
  private running = new Set<string>();
  private texts = new Map<string, string>();
  private lastRequest = 0;
  private sleeping = true;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.connectors = allConnectors(env.DISABLE_CONNECTORS ? new RegExp(env.DISABLE_CONNECTORS) : null);
    for (const c of this.connectors) this.states.set(c.id, newState(c));
    ctx.blockConcurrencyWhile(async () => this.restore());
  }

  // ---------- storage ----------

  private restore() {
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS texts (name TEXT NOT NULL, part INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (name, part))');
    const parts = new Map<string, string[]>();
    for (const row of sql.exec<{ name: string; part: number; body: string }>('SELECT name, part, body FROM texts ORDER BY name, part')) {
      const list = parts.get(row.name) ?? [];
      list[row.part] = row.body;
      parts.set(row.name, list);
    }
    for (const [name, list] of parts) this.texts.set(name, list.join(''));

    // Connector caches (OSM snapshot, landmarks, TLEs) read and write through this store.
    setStoreBackend({ read: (name) => this.texts.get(name) ?? null, write: (name, text) => this.writeText(name, text) });

    for (const c of this.connectors) {
      const saved = this.texts.get(`state:${c.id}`);
      if (!saved) continue;
      try {
        const { updated, data } = JSON.parse(saved);
        const s = this.states.get(c.id)!;
        s.data = data;
        s.updated = updated;
        this.nextDue.set(c.id, (updated ?? 0) + c.intervalMs);
      } catch { /* ignore a broken snapshot */ }
    }
  }

  private writeText(name: string, text: string) {
    this.texts.set(name, text);
    const sql = this.ctx.storage.sql;
    sql.exec('DELETE FROM texts WHERE name = ?', name);
    for (let i = 0, part = 0; i < text.length || part === 0; i += CHUNK_CHARS, part++) {
      sql.exec('INSERT INTO texts (name, part, body) VALUES (?, ?, ?)', name, part, text.slice(i, i + CHUNK_CHARS));
    }
  }

  // ---------- polling ----------

  private async run(c: Connector<any>) {
    const s = this.states.get(c.id)!;
    this.running.add(c.id);
    try {
      await tick(c, s);
      if (c.intervalMs >= PERSIST_MIN_INTERVAL_MS && s.updated && !s.lastError) {
        this.writeText(`state:${c.id}`, JSON.stringify({ updated: s.updated, data: s.data }));
      }
    } catch (e) {
      console.error(`[hub] ${c.id}:`, e);
    } finally {
      this.running.delete(c.id);
    }
  }

  private async scheduleNext() {
    let next = Infinity;
    for (const c of this.connectors) next = Math.min(next, this.nextDue.get(c.id) ?? 0);
    await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  async alarm() {
    const now = Date.now();
    if (now - this.lastRequest > IDLE_MS) { this.sleeping = true; return; }
    for (const c of this.connectors) {
      if (this.running.has(c.id) || (this.nextDue.get(c.id) ?? 0) > now) continue;
      this.nextDue.set(c.id, now + c.intervalMs);
      // Not awaited: a slow connector (the weekly landmarks build takes ~50 s) must not hold back the 30 s ones.
      // The object stays alive while clients keep polling.
      void this.run(c);
    }
    await this.scheduleNext();
  }

  // ---------- API ----------

  async fetch(req: Request): Promise<Response> {
    this.lastRequest = Date.now();
    if (this.sleeping) {
      this.sleeping = false;
      await this.ctx.storage.setAlarm(Date.now());
    }
    const url = new URL(req.url);
    const r = handleApi(url.pathname, {
      states: this.states,
      transit: { status: 'ready', error: null, built: Number(this.env.TRANSIT_BUILT) || null, indexUrl: INDEX_URL },
    });
    return new Response(req.method === 'HEAD' ? null : r.body, {
      status: r.status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': r.maxAge ? `public, max-age=${r.maxAge}` : 'no-store',
      },
    });
  }
}
