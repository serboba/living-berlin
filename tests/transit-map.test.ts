// The engine's transit map: line colours, focus filtering, route deduplication, ribbons and badge declutter
// (engine/web/src/berlin/transit/{colors,focus,netgeom}.ts).
import { describe, expect, it } from 'vitest';
import { bakedMode, delayColor, hexRgb, inkOn, netColor, rgbHex, vivid, vividHex } from '../engine/web/src/berlin/transit/colors.ts';
import { FOCUS_VIEWS, dimmed, focus, focusMask, modeInFocus } from '../engine/web/src/berlin/transit/focus.ts';
import { badgeCandidates, declutter, dedupePolylines, ribbon, type Poly } from '../engine/web/src/berlin/transit/netgeom.ts';
import { BUS_COLOR, LINE_COLORS, TRAM_COLOR } from '../shared/transit.ts';

const line = (pts: [number, number][]) => ({ xz: Float32Array.from(pts.flat()) });
const poly = (pts: [number, number][], under = 0): Poly => ({ xz: Float32Array.from(pts.flat()), y: new Float32Array(pts.length), under: new Uint8Array(pts.length).fill(under) });

describe('line colours', () => {
  it('maps the bake route types to modes', () => {
    expect(bakedMode('subway', 'U2')).toBe('ubahn');
    expect(bakedMode('commuter', 'S41')).toBe('sbahn');
    expect(bakedMode('commuter', 'RE1')).toBe('rail');
    expect(bakedMode('commuter', 'FEX')).toBe('rail');
    expect(bakedMode('lightrail', 'M10')).toBe('tram');
    expect(bakedMode('bus', '100')).toBe('bus');
  });
  it('uses the official U-/S-Bahn colours and the BVG product colours', () => {
    expect(netColor('U2', 'ubahn')).toBe(LINE_COLORS.U2);
    expect(netColor('S7', 'sbahn')).toBe(LINE_COLORS.S7);
    expect(netColor('M10', 'tram')).toBe(TRAM_COLOR);
    expect(netColor('142', 'bus')).toBe(BUS_COLOR);
    expect(netColor('RE1', 'rail')).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it('lifts dark colours and keeps hue order (classic vivid())', () => {
    expect(rgbHex(hexRgb('#005f27'))).toBe('#005f27');
    const lum = (h: string) => { const [r, g, b] = hexRgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    expect(lum(vividHex('#005F27'))).toBeGreaterThan(lum('#005F27'));
    expect(lum(vividHex('#005F27'))).toBeLessThan(lum(vividHex('#4BB74A'))); // S2 stays darker than S8
    const [r, g, b] = vivid(hexRgb('#005F27')); expect(g).toBeGreaterThan(r); expect(g).toBeGreaterThan(b); // still green
  });
  it('picks a readable badge ink', () => {
    expect(inkOn('#F0D722')).toBe('#12141c'); // U4 yellow: dark text
    expect(inkOn('#224F86')).toBe('#ffffff');
  });
  it('colours delays from on time to late', () => {
    expect(delayColor(null)).toBe('#8a94a6');
    expect(delayColor(0)).toBe(delayColor(30));
    expect(delayColor(120)).not.toBe(delayColor(0));
    expect(delayColor(900)).toBe('#e03131');
    expect(delayColor(-120)).toBe('#2bb3d9');
  });
});

describe('focus views', () => {
  it('offers the classic views', () => {
    expect(FOCUS_VIEWS.map((v) => v.id)).toEqual(['all', 'bus', 'tram', 'ubahn', 'sbahn', 'rail', 'ferry', 'bikes']);
  });
  it('filters modes', () => {
    expect(modeInFocus('bus', 'all')).toBe(true);
    expect(modeInFocus('bus', 'bus')).toBe(true);
    expect(modeInFocus('tram', 'bus')).toBe(false);
    expect(modeInFocus('rail', 'sbahn')).toBe(false); // regional trains have their own view
    expect(modeInFocus('rail', 'rail')).toBe(true);
    expect(modeInFocus('ubahn', 'bikes')).toBe(false);
    expect(focusMask('ubahn')).toEqual([1, 0, 0, 0, 0, 0]);
    expect(focusMask('all')).toEqual([1, 1, 1, 1, 1, 1]);
  });
  it('dims everything outside the view', () => {
    const bus = { kind: 'bus', source: 'transit', props: { mode: 'bus' } }, plane = { kind: 'aircraft', source: 'aircraft', props: {} };
    expect(dimmed(bus, 'all')).toBe(false);
    expect(dimmed(plane, 'all')).toBe(false);
    expect(dimmed(bus, 'bus')).toBe(false);
    expect(dimmed(bus, 'tram')).toBe(true);
    expect(dimmed(plane, 'bus')).toBe(true);
    expect(dimmed(bus, 'bikes')).toBe(true);
  });
  it('notifies on real changes only, and falls back to all', () => {
    const seen: string[] = []; const off = focus.on((f) => seen.push(f));
    focus.set('tram'); focus.set('tram'); focus.set('nope' as any); off(); focus.set('bus'); focus.set('all');
    expect(seen).toEqual(['tram', 'all']);
    const cs: string[] = []; const off2 = focus.onColorBy((c) => cs.push(c)); focus.setColorBy('delay'); focus.setColorBy('delay'); focus.setColorBy('line'); off2();
    expect(cs).toEqual(['delay', 'line']);
  });
});

describe('route geometry', () => {
  it('drops the second direction of a route and keeps a different branch', () => {
    const a = line([[0, 0], [1000, 0], [2000, 0]]);
    const back = line([[2000, 4], [1000, 3], [0, 5]]); // the other direction, a few metres off
    const branch = line([[1000, 0], [1000, 1500]]);
    const kept = dedupePolylines([back, a, branch]);
    expect(kept.length).toBe(2);
    expect(kept).toContain(branch);
  });
  it('builds a mitred ribbon with two vertices per point', () => {
    const r = ribbon([poly([[0, 0], [100, 0], [100, 100]]), poly([[0, 0], [10, 0]], 1)]);
    expect(r.pos.length / 3).toBe(10);
    expect(r.index.length).toBe((2 + 1) * 6);
    expect([...r.under.slice(6)]).toEqual([1, 1, 1, 1]);
    expect(r.s[4]).toBeCloseTo(200); // distance along the line at the third point
    // the corner's mitre is longer than 1 (45° bisector of a right angle: √2)
    expect(Math.hypot(r.nrm[6], r.nrm[7])).toBeCloseTo(Math.SQRT2, 3);
    expect([r.nrm[2], r.nrm[5]]).toEqual([-1, 1]);
  });
});

describe('line badges', () => {
  it('spreads badges along a line by mode', () => {
    const l = { ...line([[0, 0], [8000, 0]]), text: 'U2', line: 'ubahn:U2', mode: 'ubahn', color: '#DA421E' };
    const b = badgeCandidates([l, { ...line([[0, 0], [100, 0]]), text: 'X', line: 'bus:X', mode: 'bus', color: '#000' }]);
    expect(b.length).toBe(5); // 8 km every 1.6 km; the 100 m stub gets none
    expect(b[0].x).toBeCloseTo(800);
    expect(b[0].prio).toBeGreaterThan(b[1].prio);
  });
  it('declutters by priority, keeps one line apart from itself and avoids taken boxes', () => {
    const items = [
      { x: 100, y: 100, hw: 20, hh: 10, prio: 10, line: 'a' },
      { x: 110, y: 105, hw: 20, hh: 10, prio: 50, line: 'b' }, // overlaps the first, wins
      { x: 200, y: 100, hw: 20, hh: 10, prio: 40, line: 'b' }, // same line within 140 px: dropped
      { x: 400, y: 100, hw: 20, hh: 10, prio: 30, line: 'b' },
      { x: 600, y: 100, hw: 20, hh: 10, prio: 20 }, // under a taken box
      { x: -100, y: 100, hw: 20, hh: 10, prio: 99 }, // off screen
    ];
    expect(declutter(items, { W: 800, H: 400, taken: [[580, 80, 640, 120]] })).toEqual([1, 3]);
    expect(declutter(items, { W: 800, H: 400, max: 1 })).toEqual([1]);
  });
});
