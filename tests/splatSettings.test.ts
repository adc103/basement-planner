import { describe, expect, it } from 'vitest';
import { DEFAULT_SPLAT_SETTINGS, parseSplatSettings, STOCK_SPLAT_SETTINGS } from '../src/capture/splat-settings';

describe('splat settings from the page address', () => {
  it('defaults with no ?splat=', () => {
    expect(parseSplatSettings('').settings).toEqual(DEFAULT_SPLAT_SETTINGS);
  });
  it('stock changes nothing, and keys override on top', () => {
    expect(parseSplatSettings('?splat=stock').settings).toEqual(STOCK_SPLAT_SETTINGS);
    const s = parseSplatSettings('?splat=stock,hz:90').settings;
    expect(s.hz).toBe(90);
    expect(s.prune).toBe(STOCK_SPLAT_SETTINGS.prune);
  });
  it('overrides single keys and ignores junk', () => {
    const s = parseSplatSettings('?splat=prune:0,nope:3,hz:-1').settings;
    expect(s).toEqual({ prune: 0, hz: DEFAULT_SPLAT_SETTINGS.hz, early: DEFAULT_SPLAT_SETTINGS.early, packed: DEFAULT_SPLAT_SETTINGS.packed, cutoff: DEFAULT_SPLAT_SETTINGS.cutoff });
  });
});

describe('early skip switch', () => {
  it('is on by default, off in stock and with early:0', () => {
    expect(DEFAULT_SPLAT_SETTINGS.early).toBe(1);
    expect(parseSplatSettings('?splat=stock').settings.early).toBe(0);
    expect(parseSplatSettings('?splat=early:0').settings).toEqual({ ...DEFAULT_SPLAT_SETTINGS, early: 0 });
  });
});
