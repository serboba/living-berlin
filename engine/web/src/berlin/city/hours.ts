// Opening hours as the Worker sends them (server/src/feeds/_market-hours.ts, _city.ts): open intervals in minutes from
// Berlin midnight (`base`), so "open now" is a lookup, with no opening_hours parser in the browser. A copy of the classic
// app's helpers (web/src/layers/feeds/_city.ts), which the engine cannot import because that file pulls in deck.gl.

/** iv[i] = flat [start, end, flag, ...] in minutes from base (flag 1: the source marks it uncertain); null = unknown. */
export interface Hours { base: number; until: number; day: string; iv: (number[] | null)[] }
export interface OpenState { status: 'open' | 'closed' | 'unknown' | 'none'; next: number | null; approx: boolean }

/** A single uncertain interval over the whole window is a comment ("at events"), not "open": the hours are unknown. */
const onlyComment = (iv: number[], h: Hours) => iv.length === 3 && iv[2] === 1 && iv[0] <= 0 && iv[1] >= (h.until - h.base) / 60_000;

export function stateAt(iv: number[] | null | undefined, h: Hours, now: number): OpenState {
  if (!iv || onlyComment(iv, h)) return { status: 'unknown', next: null, approx: false };
  const t = (now - h.base) / 60_000, winEnd = (h.until - h.base) / 60_000;
  if (t < 0 || t >= winEnd) return { status: 'unknown', next: null, approx: false };
  for (let i = 0; i < iv.length; i += 3) {
    if (t >= iv[i] && t < iv[i + 1]) {
      let end = iv[i + 1];
      for (let j = i + 3; j < iv.length && iv[j] <= end; j += 3) end = Math.max(end, iv[j + 1]);
      return { status: 'open', next: end >= winEnd ? null : h.base + end * 60_000, approx: iv[i + 2] === 1 };
    }
    if (iv[i] > t) return { status: 'closed', next: h.base + iv[i] * 60_000, approx: iv[i + 2] === 1 };
  }
  return { status: 'closed', next: null, approx: false };
}

const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short' });
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });
export const fmtHM = (t: number) => hm.format(t);
/** "2026-12-14" in Berlin. */
export const berlinDay = (t: number) => ymd.format(t);
export const fmtDate = (iso: string) => dateFmt.format(Date.parse(iso + 'T12:00:00Z'));

function fmtDuration(ms: number) { const m = Math.max(1, Math.round(ms / 60_000)); if (m < 60) return `${m} min`; const h = Math.floor(m / 60); return m % 60 ? `${h} h ${m % 60} min` : `${h} h`; }
function fmtWhen(t: number, now: number) {
  if (berlinDay(now) === berlinDay(t)) return fmtHM(t);
  if (berlinDay(now + 86_400_000) === berlinDay(t)) return fmtHM(t) === '00:00' ? 'midnight' : `tomorrow ${fmtHM(t)}`;
  return `${dayFmt.format(t)} ${fmtHM(t)}`;
}

/** "Open · closes in 40 min", "Closed · opens 12:00". */
export function statusText(s: OpenState, now: number): string {
  const q = s.approx ? ' (approx.)' : '';
  if (s.status === 'open') { if (s.next === null) return `Open now${q}`; const d = s.next - now; return d <= 90 * 60_000 ? `Open · closes in ${fmtDuration(d)}${q}` : `Open until ${fmtWhen(s.next, now)}${q}`; }
  if (s.status === 'closed') return s.next ? `Closed · opens ${s.next - now <= 3600e3 ? `in ${fmtDuration(s.next - now)}` : fmtWhen(s.next, now)}${q}` : 'Closed';
  if (s.status === 'unknown') return 'Hours not machine-readable';
  return 'No opening hours in the data';
}

/** Today's opening ranges ("12:00–16:30, 18:00–22:00", "closed today", "open 24 hours"), null when unknown. */
export function todayText(iv: number[] | null | undefined, h: Hours, now: number): string | null {
  if (!iv || onlyComment(iv, h)) return null;
  const k = Math.floor((now - h.base) / 86_400_000 + 1 / 48), s = k * 1440, e = s + 1440, parts: string[] = []; let full = false;
  for (let i = 0; i < iv.length; i += 3) {
    const a = Math.max(iv[i], s), b = Math.min(iv[i + 1], e); if (b <= a) continue; if (a === s && b === e) full = true;
    const from = iv[i] < s ? '00:00' : fmtHM(h.base + iv[i] * 60_000);
    const to = iv[i + 1] > e ? (iv[i + 1] - e <= 8 * 60 ? fmtHM(h.base + iv[i + 1] * 60_000) : '24:00') : iv[i + 1] === e ? '24:00' : fmtHM(h.base + iv[i + 1] * 60_000);
    parts.push(`${from}–${to}${iv[i + 2] ? ' (approx.)' : ''}`);
  }
  return full ? 'open 24 hours' : parts.length ? parts.join(', ') : 'closed today';
}
