import { describe, expect, it } from 'vitest';
import { setupCard } from '../src/core/setup-card';

describe('room setup choices', () => {
  it('allows manual drawing while looking and shows the room summary before import', () => {
    expect(setupCard('looking', '', true, true)).toMatchObject({ draw: true, use: false });
    expect(setupCard('found', '4 walls', true, true)).toMatchObject({
      detail: '4 walls', use: true, draw: true, scan: false,
    });
  });

  it('offers a scan only while available, with settings guidance after a failed attempt', () => {
    expect(setupCard('none', '', true, true)).toMatchObject({ scan: true, draw: true, trace: true });
    expect(setupCard('found', '4 walls', true, true).trace).toBe(false);
    const failed = setupCard('failed', '', false, true);
    expect(failed).toMatchObject({ scan: false, draw: true, use: false });
    expect(failed.body).toContain('Space Setup');
  });

  it('prevents conflicting choices while busy or waiting for placement', () => {
    for (const state of ['scanning', 'importing', 'found', 'none']) {
      const ready = state === 'scanning' || state === 'importing';
      expect(setupCard(state, '', true, ready)).toMatchObject({ use: false, scan: false, draw: false });
    }
  });

  it('explains a refused import and keeps a manual way forward', () => {
    expect(setupCard('import-failed', 'Edited wall', false, true)).toMatchObject({
      body: 'Edited wall', draw: true, use: false, dismiss: 'Not now',
    });
  });
});
