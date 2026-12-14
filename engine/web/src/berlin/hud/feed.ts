// City activity without the noise: many entries of one sort ("Traffic jam: Berliner Allee", "Traffic jam: Buckower
// Damm", ...) become one ("Traffic jams on 14 roads", with the first few named), and no single sort fills the list.
// Applied by the engine's App to its feed items before it sorts and trims them (App.hud.feed).

export interface FeedItem { t: number; id: string; text: string; sub: string; w: number; act: () => void; c: string; icon: string }
/** At most this many entries of one icon (layer) after grouping. */
const PER_KIND = 4;
/** "Traffic jam" → how a group of them reads. */
const GROUP_TEXT: Record<string, (n: number) => string> = {
  'Traffic jam': (n) => `Traffic jams on ${n} roads`,
  'Road closed': (n) => `${n} road closures`,
  Roadworks: (n) => `${n} roadworks sites`,
};
const sev = (c: string) => +(/sev(\d)/.exec(c)?.[1] ?? 0);

export function tidyFeed<T extends FeedItem>(items: T[]): T[] {
  const groups = new Map<string, T[]>(), out: T[] = [];
  for (const i of items) { const m = /^([^:]{3,32}):\s*(.+)$/.exec(i.text); if (!m) { out.push(i); continue; } const k = m[1]; let g = groups.get(k); if (!g) groups.set(k, (g = [])); g.push(i); }
  for (const [k, g] of groups) {
    if (g.length < 3) { out.push(...g); continue; }
    g.sort((a, b) => sev(b.c) - sev(a.c) || b.w - a.w || b.t - a.t);
    const names = g.map((i) => i.text.slice(k.length + 1).trim()), head = g[0];
    out.push({ ...head, id: 'group:' + k, text: (GROUP_TEXT[k] ?? ((n: number) => `${k} · ${n}`))(g.length), sub: `${names.slice(0, 3).join(', ')}${g.length > 3 ? ` and ${g.length - 3} more` : ''}`, t: Math.max(...g.map((i) => i.t)), w: Math.max(...g.map((i) => i.w)) + 0.05 });
  }
  // no sort fills the list on its own
  const per = new Map<string, number>();
  return out.sort((a, b) => b.w - a.w).filter((i) => { const n = (per.get(i.icon) ?? 0) + 1; per.set(i.icon, n); return n <= PER_KIND; });
}
