// File backend for the shared store: one file per name under DATA_DIR (Node server only).
import fs from 'node:fs';
import path from 'node:path';
import type { StoreBackend } from './store.ts';

export function fileStore(dir: string): StoreBackend {
  return {
    read(name) {
      const f = path.join(dir, name);
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    },
    write(name, text) {
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, name);
      fs.writeFileSync(f + '.tmp', text);
      fs.renameSync(f + '.tmp', f);
    },
  };
}
