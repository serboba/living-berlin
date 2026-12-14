// Free-floating vehicles (Dott e-scooters, nextbike and Call a Bike bikes parked outside a station) as small clusters
// on a fixed grid. GBFS vehicle ids rotate after every rental, so single vehicles cannot be followed anyway; a cell's id
// is stable between polls, so a cluster updates in place instead of thousands of marks blinking out and back in.

/** Metres per degree at Berlin's latitude (good to well under 1 % across the city). */
const M_LAT = 111_275, M_LON = 111_320 * Math.cos((52.52 * Math.PI) / 180);

export interface Cluster<T> {
  /** Stable cell key, e.g. "12_-4" */
  key: string;
  lon: number;
  lat: number;
  items: T[];
}

/** Groups points into square cells of `cellM` metres; each cluster sits at the mean position of its members. */
export function clusterPoints<T>(items: T[], at: (t: T) => [number, number], cellM = 250): Cluster<T>[] {
  const cells = new Map<string, { sx: number; sy: number; items: T[] }>();
  for (const it of items) {
    const [lon, lat] = at(it);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const k = `${Math.floor(((lon - 13.405) * M_LON) / cellM)}_${Math.floor(((lat - 52.52) * M_LAT) / cellM)}`;
    let c = cells.get(k);
    if (!c) cells.set(k, (c = { sx: 0, sy: 0, items: [] }));
    c.sx += lon; c.sy += lat; c.items.push(it);
  }
  return [...cells].map(([key, c]) => ({ key, lon: +(c.sx / c.items.length).toFixed(5), lat: +(c.sy / c.items.length).toFixed(5), items: c.items }));
}
