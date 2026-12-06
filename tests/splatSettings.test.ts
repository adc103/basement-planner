import { describe, expect, it } from 'vitest';
import { DEFAULT_SPLAT_SETTINGS, parseSplatSettings, STOCK_SPLAT_SETTINGS } from '../src/capture/splat-settings';

describe('splat settings from the page address', () => {
  it('defaults with no ?splat=', () => {
    expect(parseSplatSettings('').settings).toEqual(DEFAULT_SPLAT_SETTINGS);
  });
  it('stock is Spark as it comes, and keys override on top', () => {
    expect(parseSplatSettings('?splat=stock').settings).toEqual(STOCK_SPLAT_SETTINGS);
    const s = parseSplatSettings('?splat=stock,lod:150000').settings;
    expect(s.lod).toBe(150000);
    expect(s.px).toBe(STOCK_SPLAT_SETTINGS.px);
  });
  it('overrides single keys and ignores junk', () => {
    const s = parseSplatSettings('?splat=lod:0,px:96,hz:90,nope:3,std:-1').settings;
    expect(s).toMatchObject({ lod: 0, px: 96, hz: 90, std: DEFAULT_SPLAT_SETTINGS.std });
  });
});
