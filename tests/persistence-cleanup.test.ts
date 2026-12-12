import { describe, expect, it } from 'vitest';
import { dropOldStorage } from '../src/core/persistence';

describe('storage left by older versions of the app', () => {
  it('is removed; the current keys and other sites’ keys stay', () => {
    const m = new Map<string, string>([
      ['bp:plan:v2', '{}'],
      ['bp:plan:v2:before-import', '{}'],
      ['bp:capture:v1', '{}'],
      ['bp:plan-anchor:2026', 'uuid'],
      ['bp:plan-roomfit:2026', '{}'],
      ['bp:dev', '1'],
      ['bp:scene-brightness', '1.15'],
      ['bp:plan', 'old'],
      ['bp:lab:anchor', 'old'],
      ['other:thing', 'keep'],
    ]);
    const storage = {
      get length() {
        return m.size;
      },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
    expect(dropOldStorage(storage).sort()).toEqual(['bp:lab:anchor', 'bp:plan']);
    expect([...m.keys()]).toEqual(['bp:plan:v2', 'bp:plan:v2:before-import', 'bp:capture:v1', 'bp:plan-anchor:2026', 'bp:plan-roomfit:2026', 'bp:dev', 'bp:scene-brightness', 'other:thing']);
  });
});
