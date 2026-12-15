import { describe, expect, it } from 'vitest';
import { SCENES } from '../engine/web/src/berlin/extras/showreel.ts';

describe('cinema mode scenes', () => {
  it('every scene has a title, a text and a hold', () => {
    for (const s of SCENES) { expect(s.title.length).toBeGreaterThan(2); expect(s.text).toBeTruthy(); expect(s.hold).toBeGreaterThan(4); }
  });
  it('starts and ends in the present, with the real light', () => {
    expect(SCENES[0].look?.past).toBeNull(); expect(SCENES.at(-1)!.look?.light).toBeNull();
  });
  it('plays for a few minutes', () => {
    const t = SCENES.reduce((a, s) => a + s.hold + 5, 0); expect(t).toBeGreaterThan(150); expect(t).toBeLessThan(360);
  });
});
