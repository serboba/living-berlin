// Rain radar: DWD RADOLAN composite via Bright Sky. 5-minute precipitation on a 1 km polar-stereographic grid,
// recent past plus a ~2 h nowcast. https://brightsky.dev/docs/#/operations/getRadar
import { getJson, type Connector } from '../core/connector.ts';

export interface RadarData {
  /** Image corners for a MapLibre image source: [NW, NE, SE, SW] as [lon, lat]. */
  corners: [number, number][];
  width: number;
  height: number;
  /** Frames, oldest first. `data` is base64 of width×height bytes, each 0–255 = precipitation in 0.01 mm / 5 min (clamped). */
  frames: { t: string; forecast: boolean; data: string }[];
  source: string;
}

interface BrightSkyRadar {
  radar: { timestamp: string; source: string; precipitation_5: number[][] }[];
  geometry: { type: 'Polygon'; coordinates: [number, number][] };
}

export const brightskyRadar: Connector<RadarData> = {
  id: 'brightsky-radar',
  intervalMs: 5 * 60_000,
  attribution: 'Rain radar: © Deutscher Wetterdienst (DWD), RADOLAN, via Bright Sky',
  async fetch() {
    // 60 km radius around Mitte covers all of Berlin with margin.
    const url = 'https://api.brightsky.dev/radar?lat=52.52&lon=13.405&distance=60000&format=plain';
    const j = await getJson<BrightSkyRadar>(url);
    if (!j.radar?.length) throw new Error('no radar frames');
    // Bright Sky returns the polygon as NW, SW, SE, NE (first row of the grid is the northernmost).
    const [nw, sw, se, ne] = j.geometry.coordinates;
    const height = j.radar[0].precipitation_5.length;
    const width = j.radar[0].precipitation_5[0].length;
    const now = Date.now();
    const frames = j.radar.map((f) => {
      const bytes = new Uint8Array(width * height);
      f.precipitation_5.forEach((row, y) => row.forEach((v, x) => { bytes[y * width + x] = Math.min(255, Math.max(0, v)); }));
      return { t: f.timestamp, forecast: f.source === 'forecast' || Date.parse(f.timestamp) > now, data: Buffer.from(bytes).toString('base64') };
    });
    return { corners: [nw, ne, se, sw], width, height, frames, source: url };
  },
};
