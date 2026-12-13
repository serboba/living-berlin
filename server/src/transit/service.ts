// Loads the transit index, rebuilds it weekly in a child process, and serves vehicle snapshots.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lineColor, lineKey, type Mode, type TransitIndex, type TransitLine } from '../../../shared/transit.ts';
import { buildLines } from './lines.ts';
import { TransitEngine, type VehiclesSnapshot } from './engine.ts';
import type { RTData } from '../connectors/vbb-gtfsrt.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WEEK = 7 * 86_400_000;

export class TransitService {
  engine: TransitEngine | null = null;
  status: 'loading' | 'building' | 'ready' | 'error' = 'loading';
  error: string | null = null;
  private building = false;
  private cache: { at: number; snap: VehiclesSnapshot } | null = null;

  constructor(private file: string) {}

  start() {
    this.loadOrBuild();
    setInterval(() => this.loadOrBuild(), 6 * 3600_000).unref();
  }

  private load(): boolean {
    if (!fs.existsSync(this.file)) return false;
    const index = JSON.parse(zlib.gunzipSync(fs.readFileSync(this.file)).toString()) as TransitIndex;
    this.engine = new TransitEngine(index);
    this.cache = null;
    this.status = 'ready';
    console.log(`[transit] index loaded: ${index.trips.id.length} trips, ${index.routes.length} routes, built ${index.generated}`);
    return true;
  }

  private loadOrBuild() {
    try {
      const fresh = fs.existsSync(this.file) && Date.now() - fs.statSync(this.file).mtimeMs < WEEK;
      if (!this.engine && fs.existsSync(this.file)) this.load();
      if (!fresh) this.rebuild();
    } catch (e) {
      this.status = this.engine ? 'ready' : 'error';
      this.error = String(e);
      console.error('[transit]', e);
    }
  }

  /** Download the GTFS feed and rebuild the index in a separate, memory-capped process. */
  rebuild() {
    if (this.building) return;
    this.building = true;
    if (!this.engine) this.status = 'building';
    console.log('[transit] rebuilding GTFS index');
    const child = spawn(process.execPath, ['--max-old-space-size=448', '--import', 'tsx', path.join(ROOT, 'tools/build-gtfs.ts'), '--out', this.file], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    child.on('exit', (code) => {
      this.building = false;
      if (code === 0) {
        try { this.load(); this.error = null; } catch (e) { this.error = String(e); }
      } else {
        this.error = `GTFS build exited with ${code}`;
        if (!this.engine) this.status = 'error';
        console.error('[transit]', this.error);
      }
    });
  }

  /** Snapshot, cached for 2 s so many clients share one computation. */
  vehicles(rt: RTData | null): VehiclesSnapshot | null {
    if (!this.engine) return null;
    const now = Date.now();
    if (this.cache && now - this.cache.at < 2000) return this.cache.snap;
    const snap = this.engine.snapshot(now, rt);
    this.cache = { at: now, snap };
    return snap;
  }

  routes() {
    return this.engine?.index.routes.map((r) => ({ name: r.name, mode: r.mode, color: lineColor(r.name, r.mode, r.color), line: lineKey(r.mode, r.name) })) ?? [];
  }

  private linesCache = new Map<string, { engine: TransitEngine; lines: TransitLine[] }>();

  /** Simplified network polylines for the given modes, computed once per index. */
  lines(modes: Mode[]): TransitLine[] {
    if (!this.engine) return [];
    const key = [...modes].sort().join(',');
    const hit = this.linesCache.get(key);
    if (hit && hit.engine === this.engine) return hit.lines;
    const t = Date.now();
    const lines = buildLines(this.engine.index, { modes, ...(modes.includes('bus') ? { simplifyM: 6, minRunM: 200 } : {}) });
    console.log(`[transit] lines(${key}): ${lines.length} lines, ${lines.reduce((a, l) => a + l.paths.reduce((b, p) => b + p.length / 2, 0), 0)} points in ${Date.now() - t} ms`);
    if (this.linesCache.size > 8) this.linesCache.clear();
    this.linesCache.set(key, { engine: this.engine, lines });
    return lines;
  }
}
