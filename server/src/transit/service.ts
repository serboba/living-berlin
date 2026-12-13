// Local-dev host for the transit index: builds it if missing and rebuilds it weekly in a child process.
// Vehicle positions are computed in the browser (web/src/transit/); this server only serves the index file
// (/data/transit-index.json.gz) and the GTFS-RT window. On Cloudflare the index is built in CI instead.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const WEEK = 7 * 86_400_000;

export class TransitService {
  status: 'loading' | 'building' | 'ready' | 'error' = 'loading';
  error: string | null = null;
  private building = false;

  constructor(readonly file: string) {}

  start() {
    this.check();
    setInterval(() => this.check(), 6 * 3600_000).unref();
  }

  /** Build time of the index file (ms epoch), or null. */
  built(): number | null {
    return fs.existsSync(this.file) ? fs.statSync(this.file).mtimeMs : null;
  }

  private check() {
    const built = this.built();
    if (built) this.status = 'ready';
    if (!built || Date.now() - built > WEEK) this.rebuild();
  }

  /** Download the GTFS feed and rebuild the index in a separate, memory-capped process. */
  rebuild() {
    if (this.building) return;
    this.building = true;
    if (this.status !== 'ready') this.status = 'building';
    console.log('[transit] rebuilding GTFS index');
    const child = spawn(process.execPath, ['--max-old-space-size=448', '--import', 'tsx', path.join(ROOT, 'tools/build-gtfs.ts'), '--out', this.file], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    child.on('exit', (code) => {
      this.building = false;
      if (code === 0) { this.status = 'ready'; this.error = null; return; }
      this.error = `GTFS build exited with ${code}`;
      if (this.status !== 'ready') this.status = 'error';
      console.error('[transit]', this.error);
    });
  }
}
