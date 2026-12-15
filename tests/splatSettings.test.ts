import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SCAN_RESOLUTION,
  DEFAULT_SPLAT_SETTINGS,
  parseSplatSettings,
  scanFrameRate,
  SCAN_RESOLUTIONS,
  snapScanResolution,
  STOCK_SPLAT_SETTINGS,
} from '../src/capture/splat-settings';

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
    expect(s).toEqual({
      prune: 0,
      hz: DEFAULT_SPLAT_SETTINGS.hz,
      early: DEFAULT_SPLAT_SETTINGS.early,
      packed: DEFAULT_SPLAT_SETTINGS.packed,
      cutoff: DEFAULT_SPLAT_SETTINGS.cutoff,
      lowres: DEFAULT_SPLAT_SETTINGS.lowres,
    });
  });
});

describe('early skip switch', () => {
  it('is on by default, off in stock and with early:0', () => {
    expect(DEFAULT_SPLAT_SETTINGS.early).toBe(1);
    expect(parseSplatSettings('?splat=stock').settings.early).toBe(0);
    expect(parseSplatSettings('?splat=early:0').settings).toEqual({ ...DEFAULT_SPLAT_SETTINGS, early: 0 });
  });
});

describe('scan resolution', () => {
  it('snaps a saved or typed value to an offered resolution, full for junk', () => {
    expect(SCAN_RESOLUTIONS).toEqual([1, 0.85, 0.7, 0.5]);
    expect(snapScanResolution(0.7)).toBe(0.7);
    expect(snapScanResolution(0.66)).toBe(0.7);
    expect(snapScanResolution(0.2)).toBe(0.5);
    expect(snapScanResolution(3)).toBe(1);
    expect(snapScanResolution(NaN)).toBe(1);
    expect(snapScanResolution(-1)).toBe(1);
  });
  it('reads lowres from the address like the other switches', () => {
    expect(parseSplatSettings('?splat=lowres:0.7').settings.lowres).toBe(0.7);
    expect(DEFAULT_SPLAT_SETTINGS.lowres).toBe(1);
  });
});

describe('frame rate while the scan shows', () => {
  it('defaults to 70% resolution at 90 Hz', () => {
    expect(DEFAULT_SCAN_RESOLUTION).toBe(0.7);
    expect(scanFrameRate(DEFAULT_SPLAT_SETTINGS, DEFAULT_SCAN_RESOLUTION, false)).toBe(90);
  });
  it('holds 72 Hz at Full resolution unless the address sets the rate', () => {
    expect(scanFrameRate(DEFAULT_SPLAT_SETTINGS, 1, false)).toBe(72);
    expect(scanFrameRate({ ...DEFAULT_SPLAT_SETTINGS, hz: 90 }, 1, true)).toBe(90);
    expect(scanFrameRate({ ...DEFAULT_SPLAT_SETTINGS, hz: 72 }, 0.5, true)).toBe(72);
  });
  it('leaves the rate alone when hz is 0', () => {
    expect(scanFrameRate(STOCK_SPLAT_SETTINGS, 0.7, false)).toBe(0);
    expect(scanFrameRate(STOCK_SPLAT_SETTINGS, 1, false)).toBe(0);
  });
});
