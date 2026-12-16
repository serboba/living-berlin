import { describe, expect, it } from 'vitest';
// loaded by a computed path so the root typecheck (tsconfig.json, DOM typings of its own) does not pull in the engine's
// UI code, which is checked by engine/tsconfig.json
const path: string = '../engine/web/src/berlin/extras/showreel.ts';
const { SCENES } = (await import(path)) as { SCENES: { title: string; text: unknown; hold: number; look?: { past?: string | null; light?: number | null } }[] };

describe('cinema mode scenes', () => {
  it('every scene has a title, a text and a hold', () => {
    for (const s of SCENES) { expect(s.title.length).toBeGreaterThan(2); expect(s.text).toBeTruthy(); expect(s.hold).toBeGreaterThan(4); }
  });
  it('starts and ends in the present, with the real light', () => {
    expect(SCENES[0].look?.past).toBeNull(); expect(SCENES.at(-1)!.look?.light).toBeNull();
  });
  it('plays for a few minutes', () => {
    const t = SCENES.reduce((a, s) => a + s.hold * 0.62 + 3.5, 0); expect(t).toBeGreaterThan(100); expect(t).toBeLessThan(360);
  });
});
