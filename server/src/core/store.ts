// Small named-text cache shared by connectors that keep snapshots between restarts (OSM, landmarks, TLEs).
// Runtime-neutral and synchronous for callers: the host plugs in a backend at startup.
// - Node server: files under DATA_DIR (store-node.ts)
// - Cloudflare: Durable Object storage, preloaded into memory when the object starts (cf/hub.ts)
// Without a backend, values live in memory only.

export interface StoreBackend {
  read(name: string): string | null;
  write(name: string, text: string): void;
}

const memory = new Map<string, string>();
let backend: StoreBackend = {
  read: (name) => memory.get(name) ?? null,
  write: (name, text) => void memory.set(name, text),
};

export function setStoreBackend(b: StoreBackend) { backend = b; }

export function readText(name: string): string | null {
  try { return backend.read(name); } catch (e) { console.warn(`[store] read ${name}:`, e instanceof Error ? e.message : e); return null; }
}

export function writeText(name: string, text: string) {
  try { backend.write(name, text); } catch (e) { console.warn(`[store] write ${name}:`, e instanceof Error ? e.message : e); }
}
