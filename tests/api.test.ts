import { describe, expect, it } from 'vitest';
import { handleApi } from '../server/src/core/api.ts';

const ctx = { states: new Map(), transit: { status: 'ready' as const, error: null, built: null, indexUrl: '/data/transit-index.json.gz' } };

describe('handleApi', () => {
  it('answers malformed escapes with 4xx instead of throwing', () => {
    expect(handleApi('/api/transit/rt/trip/%E0%A4%A', ctx).status).toBe(400);
    expect(handleApi('/api/feeds/%E0', ctx).status).toBe(404);
  });
  it('404s unknown paths', () => {
    expect(handleApi('/api/nope', ctx).status).toBe(404);
  });
});
