// Best-effort parser for the free-text opening hours of the berlin.de Christmas market dataset, e.g.
//   "Mo.-Sa. 11-21 Uhr / So. 13-19 Uhr (24.-26.12. geschlossen)"
//   "Freitag, 11.12.2026: 14–22 Uhr\nSamstag, 12.12.2026: 12–22 Uhr"
//   "täglich 11-22 Uhr \ngeschlossen 22.11.2026 und 24.12.2026"
// plus the season dates ("von"/"bis", which may be lists). Nothing is invented: a day without a matching rule has no
// hours (the UI then shows the original text), "ab 15 Uhr" without a closing time is flagged as uncertain.

/** Minutes after midnight [start, end, uncertain]. end may exceed 1440 (past midnight). */
export type DayRange = [number, number, 0 | 1];

const MONTHS = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const DAY_RE = /\b(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|mo|di|mi|do|fr|sa|so)(?:s)?\b\.?/g;
const DAY_IDX: Record<string, number> = { mo: 1, di: 2, mi: 3, do: 4, fr: 5, sa: 6, so: 0 };
const dayIdx = (w: string) => DAY_IDX[w.slice(0, 2)];

export const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const weekday = (isoDate: string) => new Date(isoDate + 'T12:00:00Z').getUTCDay();

/** Season year: the year in which the season's November/December falls. */
function fixYear(m: number, y: number | null, seasonYear: number): number {
  if (y !== null) {
    const full = y < 100 ? 2000 + y : y;
    if (full === seasonYear || full === seasonYear + 1) return full;
  }
  return m >= 7 ? seasonYear : seasonYear + 1;
}

function datesBetween(a: string, b: string): string[] {
  const out: string[] = [];
  let t = Date.parse(a + 'T12:00:00Z');
  const end = Date.parse(b + 'T12:00:00Z');
  for (let i = 0; t <= end && i < 200; i++, t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** All dd.mm.(yyyy) occurrences in a string. */
function findDates(s: string, seasonYear: number): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?/g)) {
    const d = +m[1], mo = +m[2];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    out.push(iso(fixYear(mo, m[3] ? +m[3] : null, seasonYear), mo, d));
  }
  return out;
}

/** Season days from the "von" / "bis" fields (each may be a newline list; "am 29.11., am 06.12." lists single days). */
export function seasonDays(von: string, bis: string, seasonYear: number): string[] {
  const a = findDates(von ?? '', seasonYear);
  const b = findDates(bis ?? '', seasonYear);
  const days = new Set<string>();
  if (a.length && b.length === a.length) a.forEach((x, i) => datesBetween(x, b[i]).forEach((d) => days.add(d)));
  else if (a.length === 1 && b.length === 1) datesBetween(a[0], b[0]).forEach((d) => days.add(d));
  else if (a.length && !b.length) a.forEach((d) => days.add(d));
  else if (a.length && b.length) datesBetween(a[0], b[b.length - 1]).forEach((d) => days.add(d));
  return [...days].sort();
}

interface Spec { days: Set<number> | null; dates: Set<string> | null }
interface Rule { spec: Spec; ranges: DayRange[]; closed: boolean }

function mask(s: string, start: number, len: number) { return s.slice(0, start) + ' '.repeat(len) + s.slice(start + len); }

function parseTime(h: string, m: string | undefined): number | null {
  const hh = +h, mm = m ? +m : 0;
  if (hh > 24 || mm > 59) return null;
  return hh * 60 + mm;
}

/** Parse the free text into rules (one per day/date specification). */
export function parseRules(text: string, seasonYear: number): Rule[] {
  const norm = (text ?? '')
    .toLowerCase()
    .replace(/[–—−]/g, '-')
    .replace(/(\d)\s*:\s+(\d)/g, '$1:$2')
    .replace(/\r/g, '');
  // segments: lines, " / ", ";" and parentheses
  const segments = norm.split(/\n|\s\/\s|;|\(|\)/).map((s) => s.trim()).filter(Boolean);
  const rules: Rule[] = [];
  let pending: Spec | null = null; // a line that names days but no times ("Montag bis Samstag,") applies to the next line
  for (let seg of segments) {
    const closed = /geschlossen|\bzu\b|closed|bleibt .*geschlossen/.test(seg);
    type Tok = { pos: number; kind: 'days' | 'dates' | 'time'; days?: number[]; dates?: string[]; range?: DayRange };
    const toks: Tok[] = [];
    const take = (re: RegExp, f: (m: RegExpMatchArray) => Tok | null) => {
      for (const m of [...seg.matchAll(re)]) {
        const t = f(m);
        if (t) { toks.push(t); seg = mask(seg, m.index!, m[0].length); }
      }
    };
    // named days
    take(/heiligabend|heiligen abend/g, (m) => ({ pos: m.index!, kind: 'dates', dates: [iso(seasonYear, 12, 24)] }));
    take(/silvester|sylvester/g, (m) => ({ pos: m.index!, kind: 'dates', dates: [iso(seasonYear, 12, 31)] }));
    take(/neujahr/g, (m) => ({ pos: m.index!, kind: 'dates', dates: [iso(seasonYear + 1, 1, 1)] }));
    take(/(?:1\.\s*(?:und|&|\/|,)\s*2\.\s*(?:weihnachts)?feiertag\w*|weihnachtsfeiertage?)/g, (m) => ({ pos: m.index!, kind: 'dates', dates: [iso(seasonYear, 12, 25), iso(seasonYear, 12, 26)] }));
    // "24. Dezember", "25./26. Dezember"
    take(new RegExp(`((?:\\d{1,2}\\.\\s*(?:\\/|,|und|&|-)?\\s*)+)(${MONTHS.join('|')})`, 'g'), (m) => {
      const mo = MONTHS.indexOf(m[2]) + 1;
      const ds = [...m[1].matchAll(/\d{1,2}/g)].map((x) => +x[0]).filter((d) => d >= 1 && d <= 31);
      const isRange = /-/.test(m[1]) && ds.length === 2;
      const y = fixYear(mo, null, seasonYear);
      const dates = isRange ? datesBetween(iso(y, mo, ds[0]), iso(y, mo, ds[1])) : ds.map((d) => iso(y, mo, d));
      return dates.length ? { pos: m.index!, kind: 'dates', dates } : null;
    });
    // date ranges "06.12.2026 - 10.12.2026", "24.-26.12.24"
    take(/(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?\s*(?:-|bis)\s*(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?/g, (m) => {
      const [d1, m1, d2, m2] = [+m[1], +m[2], +m[4], +m[5]];
      if (m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12) return null;
      return { pos: m.index!, kind: 'dates', dates: datesBetween(iso(fixYear(m1, m[3] ? +m[3] : null, seasonYear), m1, d1), iso(fixYear(m2, m[6] ? +m[6] : null, seasonYear), m2, d2)) };
    });
    take(/(\d{1,2})\.\s*-\s*(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?!\d))?/g, (m) => {
      const mo = +m[3];
      if (mo < 1 || mo > 12) return null;
      const y = fixYear(mo, m[4] ? +m[4] : null, seasonYear);
      return { pos: m.index!, kind: 'dates', dates: datesBetween(iso(y, mo, +m[1]), iso(y, mo, +m[2])) };
    });
    // single dates "13.12.2026", "29.11."
    take(/(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2}(?![\d:.]))?/g, (m) => {
      const d = +m[1], mo = +m[2];
      if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
      return { pos: m.index!, kind: 'dates', dates: [iso(fixYear(mo, m[3] ? +m[3] : null, seasonYear), mo, d)] };
    });
    // weekdays (lists and ranges)
    if (/täglich|jeden tag|alle tage/.test(seg)) toks.push({ pos: seg.search(/täglich|jeden tag|alle tage/), kind: 'days', days: [0, 1, 2, 3, 4, 5, 6] });
    const dayMatches = [...seg.matchAll(DAY_RE)];
    for (let i = 0; i < dayMatches.length; i++) {
      const m = dayMatches[i];
      const next = dayMatches[i + 1];
      const between = next ? seg.slice(m.index! + m[0].length, next.index!) : '';
      if (next && /^\s*(-{1,2}|bis)\s*$/.test(between)) {
        const a = dayIdx(m[1]), b = dayIdx(next[1]);
        const days: number[] = [];
        for (let d = a, k = 0; k < 7; d = (d + 1) % 7, k++) { days.push(d); if (d === b) break; }
        toks.push({ pos: m.index!, kind: 'days', days });
        i++;
      } else toks.push({ pos: m.index!, kind: 'days', days: [dayIdx(m[1])] });
    }
    for (const m of dayMatches) seg = mask(seg, m.index!, m[0].length);
    // time ranges "11-22 uhr", "14:00 uhr - 24:00 uhr", "von 12 bis 18", "11.00-21.00", "ab 15 uhr"
    take(/(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?\s*(?:-{1,2}|bis)\s*(\d{1,2})(?:[:.](\d{2}))?(?!\d)/g, (m) => {
      const s = parseTime(m[1], m[2]);
      let e = parseTime(m[3], m[4]);
      if (s === null || e === null) return null;
      if (e <= s) e += 1440;
      return { pos: m.index!, kind: 'time', range: [s, e, 0] };
    });
    take(/\bab\s+(\d{1,2})(?:[:.](\d{2}))?\s*uhr/g, (m) => {
      const s = parseTime(m[1], m[2]);
      return s === null ? null : { pos: m.index!, kind: 'time', range: [s, Math.max(s + 60, 22 * 60), 1] };
    });
    toks.sort((a, b) => a.pos - b.pos);

    // group: a spec (days/dates) followed by its time ranges
    let spec: Spec | null = null;
    let specHasTime = false;
    let lineRules: Rule[] = [];
    for (const t of toks) {
      if (t.kind === 'time') {
        if (!spec) { spec = pending ?? { days: null, dates: null }; pending = null; }
        let r = lineRules.find((x) => x.spec === spec);
        if (!r) { r = { spec, ranges: [], closed: false }; lineRules.push(r); }
        r.ranges.push(t.range!);
        specHasTime = true;
      } else {
        if (!spec || specHasTime) { spec = { days: null, dates: null }; specHasTime = false; }
        if (t.kind === 'days') { spec.days ??= new Set(); t.days!.forEach((d) => spec!.days!.add(d)); }
        else { spec.dates ??= new Set(); t.dates!.forEach((d) => spec!.dates!.add(d)); }
      }
    }
    if (closed) {
      // every date/day spec in this segment is closed; time ranges in a "closed" line are ignored
      const specs = toks.length ? collectSpecs(toks) : [];
      lineRules = specs.map((s) => ({ spec: s, ranges: [], closed: true }));
    } else if (spec && !specHasTime) {
      pending = spec; // "Montag bis Samstag," → next line
    }
    rules.push(...lineRules);
  }
  return rules;
}

function collectSpecs(toks: { kind: string; days?: number[]; dates?: string[] }[]): Spec[] {
  const dates = new Set<string>();
  const days = new Set<number>();
  for (const t of toks) {
    if (t.kind === 'dates') t.dates!.forEach((d) => dates.add(d));
    if (t.kind === 'days') t.days!.forEach((d) => days.add(d));
  }
  // a closed line with dates closes those dates; with weekdays only, those weekdays
  if (dates.size) return [{ dates, days: null }];
  if (days.size) return [{ dates: null, days }];
  return [];
}

/**
 * Opening ranges per season day. Precedence: date-specific rules (closed beats open), then the first weekday rule that
 * matches, then rules without a day spec. A weekday not named by any weekday rule is closed; days without any rule are
 * omitted (hours unknown).
 */
export function marketDayHours(text: string, days: string[], seasonYear: number): Map<string, DayRange[]> {
  const rules = parseRules(text, seasonYear);
  const out = new Map<string, DayRange[]>();
  for (const day of days) {
    const wd = weekday(day);
    const dated = rules.filter((r) => r.spec.dates?.has(day));
    if (dated.some((r) => r.closed)) { out.set(day, []); continue; }
    let r: Rule | undefined = dated.find((x) => x.ranges.length);
    if (!r) {
      const wdRules = rules.filter((x) => !x.closed && !x.spec.dates && x.spec.days?.has(wd));
      if (rules.some((x) => x.closed && !x.spec.dates && x.spec.days?.has(wd))) { out.set(day, []); continue; }
      r = wdRules[0];
    }
    if (!r) {
      const generic = rules.filter((x) => !x.closed && !x.spec.dates && !x.spec.days);
      if (generic.length) { out.set(day, mergeRanges(generic.flatMap((g) => g.ranges))); continue; }
    }
    if (r) out.set(day, mergeRanges(r.ranges));
    // Only weekday rules and none covers this weekday (e.g. "Mi–Sa 17–22 Uhr" on a Sunday): closed that day.
    else if (rules.some((x) => !x.closed && x.spec.days && !x.spec.dates) && !rules.some((x) => !x.closed && !x.spec.days && !x.spec.dates)) out.set(day, []);
  }
  return out;
}

function mergeRanges(rs: DayRange[]): DayRange[] {
  const s = [...rs].sort((a, b) => a[0] - b[0]);
  const out: DayRange[] = [];
  for (const r of s) {
    const l = out[out.length - 1];
    if (l && r[0] <= l[1]) { l[1] = Math.max(l[1], r[1]); l[2] = (l[2] && r[2]) as 0 | 1; }
    else out.push([r[0], r[1], r[2]]);
  }
  return out;
}
