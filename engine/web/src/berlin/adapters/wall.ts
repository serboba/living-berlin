// The Berlin Wall, from our Worker's `berlin-wall` connector (server/src/feeds/berlin-wall.ts), as three adapters on the
// one feed, each a layer and a line in the Data sources drawer:
//   wall        the course of 1989 (Geoportal Berlin, dl-de/zero-2.0; drawn by berlin/city/wall3d.ts as an exaggerated
//               glowing line) and the memorial sites, watchtowers and memorials to its victims (OpenStreetMap, ODbL,
//               Wikipedia leads CC BY-SA 4.0)
//   wallpieces  what survives (OpenStreetMap; photos from Wikimedia Commons), drawn as 3D Wall elements
//   divided     Divided Berlin 1945–1990: the four sectors (drawn on the ground) and the border crossings 1961–1989
// The payload itself goes to berlin/city/data.ts for the 3D drawing; entities carry the cards.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter, type Envelope } from '../adapter.ts';
import { setCityData } from '../city/data.ts';
import { wikiCard, type MemorialKind, type PieceKind, type SectorId, type WallData } from '../city/types.ts';

const GEO = 'Geoportal Berlin, Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen (dl-de/zero-2.0)';
let stamp: number | null = null;
/** Every adapter here reads the same envelope: keep the payload once. */
function keep(f: Envelope<WallData> | null): WallData | null {
  if (!f?.data) return null;
  if (f.updated !== stamp) { stamp = f.updated; setCityData('wall', f.data); }
  return f.data;
}
const t0 = (d: WallData, f: Envelope<WallData>) => d.builtAt || f.updated || Date.now();
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);
const rows = (r: [string, unknown][]) => r.filter(([, v]) => v != null && v !== '').map(([name, value]) => ({ name, value: String(value) }));

const MEMORIAL: Record<MemorialKind, string> = { site: 'Wall memorial site', remnant: 'Wall remnant', tower: 'Watchtower', victims: 'Memorial to people killed at the Wall', memorial: 'Wall memorial' };
export const PIECE: Record<PieceKind, { kick: string; what: string }> = {
  original: { kick: 'Wall, still standing', what: 'An original stretch of the border wall, where it stood' },
  hinterland: { kick: 'Hinterland wall, still standing', what: 'The inner wall on the East side, where it stood' },
  segment: { kick: 'Wall segment, moved', what: 'Wall elements put up away from the course' },
  tower: { kick: 'Watchtower', what: 'A border watchtower' },
};
export const SECTOR_COLOR: Record<SectorId, string> = { us: '#5f8fd6', uk: '#5fae7f', fr: '#9a7fd0', su: '#c8644f' };

const wall = defineAdapter<[WallData]>({
  id: 'wall', urls: ['/api/feeds/berlin-wall'], intervalMs: 60 * 60e3, staleAfterMs: 8 * 86400e3,
  map([f]) {
    const d = keep(f); if (!d || !f) return undefined; const t = t0(d, f);
    const course: Entity = {
      id: 'wall:course', kind: 'place', source: 'wall', label: 'Berlin Wall, 1961–1989', lat: 52.5352, lon: 13.3903, t, basis: 'historical',
      props: {
        kick: 'Where the Wall stood in 1989', mark: { far: 60 },
        readings: rows([['Border wall', `${d.stats.wallKm} km`], ['Inner wall', `${d.stats.innerKm} km`], ['Border elsewhere', d.stats.borderKm ? `${d.stats.borderKm} km (rivers, mostly)` : null], ['Drawn', 'Glowing line, raised far above its real 3.6 m so it reads from the whole-city view'], ['Course', GEO]]),
        ...(d.about ? { wiki: wikiCard('Q5086', 'Berlin Wall', d.about.extract, d.about.url, null) } : {}),
      },
    };
    const mem = d.memorials.map((m): Entity => ({
      id: 'wall:' + m.id, kind: 'place', source: 'wall', label: m.nameEn ?? m.name, lat: m.lat, lon: m.lon, t, basis: 'historical',
      props: {
        kick: MEMORIAL[m.kind] ?? 'Wall memorial', major: m.major, ...(m.major ? { mark: { far: 9 } } : {}),
        readings: rows([['Name', m.nameEn && m.nameEn !== m.name ? m.name : null], ['Inscription', m.inscription], ['From the 1989 course', km(m.dist)], ['Opening hours', m.openingHours], ['Source', '© OpenStreetMap contributors (ODbL)']]),
        ...(m.extract ? { wiki: wikiCard(m.id, m.nameEn ?? m.name, m.extract, m.wiki, null) } : {}), ...(m.website ? { url: m.website } : {}),
      },
    }));
    return { entities: [course, ...mem] };
  },
  record: {
    name: 'Berlin Wall: course of 1989 and memorials', provider: 'Geoportal Berlin (WFS berlinermauer), OpenStreetMap contributors, Wikipedia; via the Living Berlin Worker',
    category: 'history', docs: 'https://gdi.berlin.de/services/wfs/berlinermauer', dataType: 'WFS GeoJSON + Overpass JSON',
    license: 'Course: dl-de/zero-2.0 (Geoportal Berlin; traced by the Forum für Geschichte und Gegenwart e.V.); memorials: ODbL 1.0 (© OpenStreetMap contributors); texts: CC BY-SA 4.0 (Wikipedia)',
    updateFrequency: 'rebuilt weekly by the Worker', limitations: 'The line is drawn far taller than the real 3.6 m wall so it can be seen from the whole-city view.',
  },
});

const pieces = defineAdapter<[WallData]>({
  id: 'wallpieces', urls: ['/api/feeds/berlin-wall'], intervalMs: 60 * 60e3, staleAfterMs: 8 * 86400e3,
  map([f]) {
    const d = keep(f); if (!d || !f) return undefined; const t = d.pieces?.builtAt || t0(d, f);
    return {
      entities: (d.pieces?.list ?? []).map((p): Entity => ({
        id: 'wallpieces:' + p.id, kind: 'place', source: 'wallpieces', label: p.name, lat: p.lat, lon: p.lon, t, basis: 'observed',
        props: {
          kick: PIECE[p.kind]?.kick ?? 'Wall piece', piece: { kind: p.kind, mural: p.mural },
          readings: rows([['What', PIECE[p.kind]?.what], ['Length', p.lengthM ? km(p.lengthM) : null], ['Height', p.heightM ? `${p.heightM} m` : null], ['Painted', p.mural ? 'Yes, murals' : null], ['Where', p.area], ['Near', p.near], ['From the 1989 course', km(p.dist)], ['About', p.description], ['Source', `© OpenStreetMap contributors (ODbL), ${p.osm.length} element${p.osm.length === 1 ? '' : 's'}`]]),
          ...(p.photo ? { wiki: wikiCard(p.id, p.name, null, null, p.photo) } : {}),
        },
      })),
    };
  },
  record: {
    name: 'Surviving pieces of the Berlin Wall', provider: 'OpenStreetMap contributors, Wikimedia Commons; via the Living Berlin Worker', category: 'history', docs: 'https://wiki.openstreetmap.org/wiki/Berlin_Wall',
    dataType: 'Overpass JSON + Commons image info', license: 'ODbL 1.0 (© OpenStreetMap contributors); photos: each file\'s own free licence and author (Wikimedia Commons)',
    updateFrequency: 'rebuilt weekly by the Worker', limitations: 'What OSM maps as the Wall; drawn as 3D Wall elements, scaled up from far away so they can be found.',
  },
});

const divided = defineAdapter<[WallData]>({
  id: 'divided', urls: ['/api/feeds/berlin-wall'], intervalMs: 60 * 60e3, staleAfterMs: 8 * 86400e3,
  map([f]) {
    const d = keep(f), v = d?.divided; if (!d || !f) return undefined; if (!v) return { entities: [] }; const t = v.source.builtAt || t0(d, f);
    const sectors = v.sectors.map((s): Entity => {
      const w = v.about[s.id === 'su' ? 'en:East Berlin' : 'en:West Berlin'];
      return {
        id: 'divided:' + s.id, kind: 'place', source: 'divided', label: s.name, lat: s.at[1], lon: s.at[0], t, basis: 'historical',
        props: { kick: s.label, sector: s.id, readings: rows([['Held by', s.power], ['When', s.held], ['History', s.facts], ['Area', `${Math.round(s.km2)} km²`], ['Boroughs then', s.districts.join(', ')], ['Outline', GEO]]), ...(w ? { wiki: wikiCard(s.id === 'su' ? 'Q56036' : 'Q56037', s.id === 'su' ? 'East Berlin' : 'West Berlin', w.extract, w.url, null) } : {}) },
      };
    });
    const crossings = v.crossings.map((c): Entity => ({
      id: 'divided:' + c.id, kind: 'place', source: 'divided', label: c.name, lat: c.lat, lon: c.lon, t, basis: 'historical',
      props: { kick: 'Border crossing, 1961–1989', readings: rows([['Between', c.between], ['Who could cross', c.who], ['How', c.mode], ['Opened', c.opened], ['Closed', c.closed], ['Note', c.note], ['Position', c.posSource]]), ...(c.extract ? { wiki: wikiCard(c.id, c.name, c.extract, c.wiki, null) } : {}) },
    }));
    return { entities: [...sectors, ...crossings] };
  },
  record: {
    name: 'Divided Berlin: sectors, crossings and 1953 aerial photos', provider: 'Geoportal Berlin (ALKIS Ortsteile WFS, Luftbilder 1953 WMS), Wikidata, Wikipedia; via the Living Berlin Worker',
    category: 'history', docs: 'https://gdi.berlin.de/services/wms/luftbild_1953_22', dataType: 'WFS GeoJSON, WMS JPEG tiles (loaded straight from gdi.berlin.de), SPARQL',
    license: 'Sector outlines and aerial photos 1953: dl-de/zero-2.0 (Geoportal Berlin); crossing positions: CC0 1.0 (Wikidata); facts: CC BY-SA 4.0 (Wikipedia)',
    updateFrequency: 'rebuilt weekly by the Worker; aerial photos are static', limitations: 'Sectors are merged from today\'s Ortsteile along the pre-2001 boroughs; the West boundary matches the 1989 Wall course within 100 m for about 95 %.',
  },
});

export default [wall, pieces, divided];
