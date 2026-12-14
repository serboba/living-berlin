import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { runwayFeatures } from '../tools/build-airport.ts';

type F = { properties: { kind: string; ref?: string; rot?: number }; geometry: { type: string; coordinates: number[] | number[][] } };

describe('airport markings', () => {
  it('lays markings and lights along a runway', () => {
    // a 3 km runway heading 090° (a = west end)
    const f = runwayFeatures({ ref: '09/27', a: [-1500, 0], b: [1500, 0] }) as F[];
    const n = (k: string) => f.filter((x) => x.properties.kind === k).length;
    expect(n('key')).toBe(24); // 12 piano keys per end
    expect(n('edge-light')).toBe(2 * 51);
    expect(n('approach-light')).toBe(2 * (30 + 10));
    const des = f.filter((x) => x.properties.kind === 'designator').map((x) => [x.properties.ref, x.properties.rot]);
    expect(des).toEqual([['09', 90], ['27', 270]]);
    // approach lights lie outside the runway, on the extended centreline
    const app = f.filter((x) => x.properties.kind === 'approach-light').map((x) => x.geometry.coordinates as number[]);
    const lons = app.map((c) => c[0]).sort((a, b) => a - b);
    expect(lons[0]).toBeLessThan(13.503 - 1500 / 67_900);
    expect(lons[lons.length - 1]).toBeGreaterThan(13.503 + 1500 / 67_900);
  });

  it('ships BER runways from OSM', () => {
    const j = JSON.parse(fs.readFileSync('web/src/assets/airport-ber.json', 'utf8')) as { features: F[] };
    const refs = j.features.filter((x) => x.properties.kind === 'designator').map((x) => x.properties.ref).sort();
    expect(refs).toEqual(['06L', '06R', '24L', '24R']);
  });
});
