// Guided tours and viewpoints: curated stops (position + a camera shot per stop) and the Wikipedia articles their
// text comes from. Shared by the web app (ui/tours.ts, layers/feeds/viewpoints.ts) and the server connector that
// fetches the article summaries (server/src/feeds/tour-wiki.ts → /api/feeds/wikipedia-tours).
// No invented copy: blurbs and photos are the Wikipedia lead paragraph and page image. Coordinates are Wikipedia's
// (or OpenStreetMap's where the article has none). Opening hours are OpenStreetMap's opening_hours tags and are
// indicative only.

/** A Wikipedia article: "<lang>:<Title>", e.g. "en:Brandenburg Gate". */
export type WikiKey = string;

export interface Shot { zoom: number; pitch: number; bearing: number }

export interface TourStop extends Shot {
  id: string;
  name: string;
  wiki: WikiKey;
  lon: number;
  lat: number;
}

export interface Tour {
  id: string;
  title: string;
  /** One line under the title in the list, e.g. the area. */
  area: string;
  color: string;
  /** A map layer (LayerController id) the tour switches on while it runs, e.g. the Berlin Wall. */
  layer?: string;
  stops: TourStop[];
}

export interface Viewpoint {
  id: string;
  name: string;
  /** Article for the blurb and photo (null: no article, `about` is used). */
  wiki: WikiKey | null;
  /** Short factual line, used when there is no article. */
  about?: string;
  lon: number;
  lat: number;
  /** Camera height above the ground for "Look from here" (m). */
  eyeM: number;
  /** "Viewing height" row (approximate). */
  height: string;
  /** Bearing the camera looks along for "Look from here" (towards the skyline). */
  look: number;
  /** What it is / how to get in (indicative). */
  access: string;
  /** OpenStreetMap opening_hours (indicative), or null. */
  hours: string | null;
}

const stop = (id: string, name: string, wiki: WikiKey, lat: number, lon: number, zoom: number, pitch: number, bearing: number): TourStop =>
  ({ id, name, wiki, lon, lat, zoom, pitch, bearing });

export const TOURS: Tour[] = [
  {
    id: 'wall', title: 'Berlin Wall & Cold War', area: 'Mitte, Kreuzberg, Friedrichshain', color: '#ff8a65', layer: 'wall',
    stops: [
      stop('bernauer', 'Berlin Wall Memorial', 'en:Berlin Wall Memorial', 52.535, 13.38972, 16.3, 62, 140),
      stop('traenenpalast', 'Tränenpalast', 'en:Tränenpalast', 52.5208, 13.3869, 16.7, 64, 200),
      stop('brandenburg', 'Brandenburger Tor', 'en:Brandenburg Gate', 52.5163, 13.3777, 16.6, 68, 84),
      stop('checkpoint', 'Checkpoint Charlie', 'en:Checkpoint Charlie', 52.5075, 13.39028, 17, 66, 0),
      stop('eastside', 'East Side Gallery', 'en:East Side Gallery', 52.50503, 13.43976, 16.3, 64, 310),
    ],
  },
  {
    id: 'mitte', title: 'Museum Island & Mitte', area: 'Gendarmenmarkt to Alexanderplatz', color: '#ffd166',
    stops: [
      stop('gendarmenmarkt', 'Gendarmenmarkt', 'en:Gendarmenmarkt', 52.51361, 13.39278, 16.8, 66, 0),
      stop('humboldt', 'Humboldt Forum', 'en:Humboldt Forum', 52.5175, 13.40278, 16.5, 64, 60),
      stop('dom', 'Berliner Dom', 'en:Berlin Cathedral', 52.51917, 13.40111, 16.8, 66, 75),
      stop('museumsinsel', 'Museumsinsel', 'en:Museum Island', 52.52139, 13.39556, 16.1, 60, 20),
      stop('nikolai', 'Nikolaiviertel', 'en:Nikolaiviertel', 52.51667, 13.40722, 17, 64, 160),
      stop('fernsehturm', 'Fernsehturm', 'en:Fernsehturm Berlin', 52.52083, 13.40944, 15.3, 70, 70),
    ],
  },
  {
    id: 'kreuzberg', title: 'Kreuzberg & the Spree', area: 'Canal, parks and the river', color: '#7ee0c3',
    stops: [
      stop('jmb', 'Jewish Museum Berlin', 'en:Jewish Museum Berlin', 52.50214, 13.39463, 16.8, 62, 20),
      stop('viktoriapark', 'Viktoriapark', 'en:Viktoriapark', 52.48889, 13.38056, 16, 62, 340),
      stop('admiral', 'Admiralbrücke', 'de:Admiralbrücke', 52.49528, 13.41514, 17, 64, 270),
      stop('goerli', 'Görlitzer Park', 'en:Görlitzer Park', 52.49639, 13.43778, 15.8, 58, 30),
      stop('oberbaum', 'Oberbaumbrücke', 'en:Oberbaum Bridge', 52.50194, 13.44556, 16.4, 66, 122),
      stop('molecule', 'Molecule Man', 'en:Molecule Man (sculpture)', 52.49697, 13.45906, 16.4, 64, 300),
    ],
  },
  {
    id: 'west', title: 'Tiergarten to Kurfürstendamm', area: 'Reichstag, park and City West', color: '#9cc4ff',
    stops: [
      stop('reichstag', 'Reichstag', 'en:Reichstag building', 52.51861, 13.37611, 16.4, 64, 95),
      stop('siegessaeule', 'Siegessäule', 'en:Berlin Victory Column', 52.51444, 13.35, 16, 66, 100),
      stop('zoo', 'Zoologischer Garten', 'en:Berlin Zoological Garden', 52.50833, 13.3375, 15.8, 60, 200),
      stop('gedaechtniskirche', 'Gedächtniskirche', 'en:Kaiser Wilhelm Memorial Church', 52.505, 13.335, 17, 68, 250),
      stop('kudamm', 'Kurfürstendamm', 'en:Kurfürstendamm', 52.50185, 13.3252, 16.2, 66, 245),
    ],
  },
];

export const VIEWPOINTS: Viewpoint[] = [
  { id: 'tv', name: 'Fernsehturm', wiki: 'en:Fernsehturm Berlin', lon: 13.40944, lat: 52.52083, eyeM: 203, height: '≈ 203 m (observation deck)', look: 250, access: 'Ticketed observation deck.', hours: null },
  { id: 'klunker', name: 'Klunkerkranich', wiki: null, about: 'Rooftop bar and garden on top of the Neukölln Arcaden car park, Karl-Marx-Straße.', lon: 13.43133, lat: 52.48207, eyeM: 22, height: 'Rooftop, 6th floor', look: 341, access: 'Bar; entry on the car park roof.', hours: 'Mo-We 17:00-00:00; Th 16:00-02:00; Fr-Sa 16:00-03:00; Su 16:00-00:00' },
  { id: 'siegessaeule', name: 'Siegessäule', wiki: 'en:Berlin Victory Column', lon: 13.35011, lat: 52.51451, eyeM: 51, height: '≈ 50 m (platform)', look: 80, access: 'Ticketed; stairs to the platform.', hours: 'Nov-Mar: Mo-Fr 10:00-17:00; Sa,Su 10:00-17:30; Apr-Oct: Mo-Fr 09:30-18:30; Sa,Su 09:30-19:00' },
  { id: 'panoramapunkt', name: 'Panoramapunkt', wiki: 'en:Kollhoff Tower', lon: 13.37512, lat: 52.50899, eyeM: 100, height: '≈ 100 m (Kollhoff Tower)', look: 30, access: 'Ticketed; by lift.', hours: 'Mo-Su 10:00-19:00' },
  { id: 'reichstag', name: 'Reichstag dome', wiki: 'en:Reichstag building', lon: 13.37611, lat: 52.51859, eyeM: 40, height: '≈ 40 m (glass dome)', look: 110, access: 'Free; register online in advance.', hours: '08:00-21:45; Dec 24 off; Dec 31 08:00-13:00' },
  { id: 'teufelsberg', name: 'Teufelsberg', wiki: 'en:Teufelsberg', lon: 13.24295, lat: 52.49772, eyeM: 100, height: '≈ 80 m above the city (hill)', look: 77, access: 'Former listening station on the hill; ticketed.', hours: 'We-Su 12:00-20:00' },
  { id: 'oberbaum', name: 'Oberbaumbrücke', wiki: 'en:Oberbaum Bridge', lon: 13.44566, lat: 52.50173, eyeM: 14, height: 'Bridge deck', look: 311, access: 'Free, open at all times.', hours: null },
  { id: 'gleisdreieck', name: 'Park am Gleisdreieck', wiki: 'en:Park am Gleisdreieck', lon: 13.37229, lat: 52.50164, eyeM: 24, height: 'Ground level, skyline to the north', look: 16, access: 'Free public park.', hours: null },
];

/** Every article the tours and viewpoints need (the server connector fetches these). */
export function wikiKeys(): WikiKey[] {
  const keys = new Set<WikiKey>();
  for (const t of TOURS) for (const s of t.stops) keys.add(s.wiki);
  for (const v of VIEWPOINTS) if (v.wiki) keys.add(v.wiki);
  return [...keys];
}

export function parseWikiKey(k: WikiKey): { lang: string; title: string } {
  const i = k.indexOf(':');
  return { lang: k.slice(0, i), title: k.slice(i + 1) };
}

/** A Wikipedia REST page summary, trimmed (served by /api/feeds/wikipedia-tours). */
export interface WikiPage {
  title: string;
  description: string | null;
  /** Lead paragraph, plain text. */
  extract: string | null;
  url: string;
  /** Page image; `file` is its description page (author and licence). */
  thumb: { url: string; w: number; h: number; file: string | null } | null;
  lang: string;
}
export interface TourWikiData { builtAt: number; pages: Record<WikiKey, WikiPage | null> }

/** The first sentences of a lead paragraph, up to about `max` characters (never cut mid-sentence unless one sentence
 *  is longer than that). Sentence ends: ". " followed by an upper-case letter or digit, so "c. 1200" stays intact. */
export function shortBlurb(text: string | null | undefined, max = 300): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const ends: number[] = [];
  const re = /[.!?](?=\s+["'“(]?[A-ZÄÖÜ0-9])/g;
  for (let m; (m = re.exec(t));) ends.push(m.index + 1);
  const fit = ends.filter((e) => e <= max && e >= 40);
  if (fit.length) return t.slice(0, fit[fit.length - 1]);
  return t.slice(0, max).replace(/\s+\S*$/, '') + '…';
}
