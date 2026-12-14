// Markets: Christmas markets (berlin.de, CC BY) and weekly markets (OpenStreetMap, ODbL) from our Worker's
// `city-markets` connector (server/src/feeds/city-markets.ts) → engine entities (kind "place", layer "markets").
// Christmas markets are entities only while in season (from ≤ today ≤ to). The 3D trees and beacons are drawn by
// berlin/city/markets3d.ts from the same payload (kept in berlin/city/data.ts); the entities carry the cards.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';
import { setCityData } from '../city/data.ts';
import { berlinDay, fmtDate, stateAt, statusText, todayText } from '../city/hours.ts';
import type { Market, MarketsData } from '../city/types.ts';

const SRC = 'berlin.de, Senatsverwaltung für Wirtschaft, Energie und Betriebe (CC BY)';
let data: MarketsData | null = null, stamp: number | null = null, lastMinute = -1;
const out = new Map<string, Entity>();

/** Is a Christmas market's season on today (Berlin date)? Weekly markets always are. */
export const inSeason = (m: Market, now: number) => m.kind !== 'xmas' || (!!m.from && !!m.to && m.from <= berlinDay(now) && berlinDay(now) <= m.to);

function entity(m: Market, i: number, d: MarketsData, now: number, t: number): Entity {
  const s = stateAt(d.hours.iv[i], d.hours, now), today = todayText(d.hours.iv[i], d.hours, now), xmas = m.kind === 'xmas';
  const rows: [string, string | undefined | null][] = [
    ['Now', statusText(s, now)],
    ['Dates', m.from && m.to ? (m.from === m.to ? fmtDate(m.from) : `${fmtDate(m.from)} – ${fmtDate(m.to)}`) : null],
    ['Today', today ?? (m.hours ? 'see opening hours' : 'no hours published')],
    ['Opening hours', m.hours || null], ['District', m.district], ['Address', m.address], ['About', m.notes],
    ['Source', xmas ? SRC : '© OpenStreetMap contributors (ODbL)'],
  ];
  return {
    id: 'markets:' + m.id, kind: 'place', source: 'markets', label: m.name, lat: m.lat, lon: m.lon, t, basis: 'scheduled',
    props: { kick: xmas ? 'Christmas market' : 'Weekly market', market: { kind: m.kind, open: s.status === 'open' }, ...(xmas ? { mark: { far: 24 } } : {}), readings: rows.filter(([, v]) => v).map(([name, value]) => ({ name, value })), ...(m.www ? { url: m.www } : {}) },
  };
}

function all(now: number): Entity[] {
  const d = data; if (!d) return []; const t = stamp ?? now, list: Entity[] = [];
  d.markets.forEach((m, i) => { if (inSeason(m, now)) list.push(entity(m, i, d, now, t)); });
  return list;
}

export default defineAdapter<[MarketsData]>({
  id: 'markets',
  urls: ['/api/feeds/city-markets'],
  intervalMs: 10 * 60e3, // the Worker refreshes markets every few hours; hours are evaluated here every minute
  staleAfterMs: 12 * 3600e3,
  map([f], { now }) {
    if (!f?.data) return undefined; // keep what we have
    if (f.updated !== stamp || !data) { data = f.data; stamp = f.updated; setCityData('markets', data); }
    const list = all(now); out.clear(); for (const e of list) out.set(e.id, e); lastMinute = Math.floor(now / 60e3);
    return { entities: list };
  },
  tick({ now }) {
    // "Open · closes in 40 min" moves on with the clock: re-evaluate once a minute and hand over what changed
    const m = Math.floor(now / 60e3); if (m === lastMinute || !data) return; lastMinute = m;
    const ch: Entity[] = [];
    for (const e of all(now)) { const o = out.get(e.id); if (!o || JSON.stringify(o.props) !== JSON.stringify(e.props)) { out.set(e.id, e); ch.push(e); } }
    return ch;
  },
  record: {
    name: 'Christmas and weekly markets', provider: 'berlin.de (Senatsverwaltung für Wirtschaft, Energie und Betriebe) and OpenStreetMap contributors, via the Living Berlin Worker',
    category: 'city', docs: 'https://www.berlin.de/sen/web/service/maerkte-feste/weihnachtsmaerkte/', license: 'Christmas markets: CC BY (berlin.de); weekly markets: ODbL 1.0 (© OpenStreetMap contributors)', dataType: 'JSON',
    updateFrequency: 'Christmas markets daily, weekly markets from a daily OSM snapshot; open or closed is worked out in the browser every minute',
    limitations: 'Opening hours as published; the 3D Christmas trees are deliberately oversized so they can be found from the whole-city view.',
  },
});
