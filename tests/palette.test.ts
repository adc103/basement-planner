import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PALETTE, TEXT } from '../src/ui/palette';

const colors = new Set<string>(Object.values(PALETTE));
const sizes = new Set<number>(Object.values(TEXT));
const found = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return .2126 * r + .7152 * g + .0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + .05) / (lo + .05);
};

describe('one look on every headset panel', () => {
  const panels = readdirSync('public/ui').filter((f) => f.endsWith('.uikitml'));
  it.each(panels)('%s uses the palette and the four text sizes', (file) => {
    const text = readFileSync('public/ui/' + file, 'utf8');
    expect(found(text, /(#[0-9a-f]{3,8})\b/gi).filter((c) => !colors.has(c.toLowerCase()))).toEqual([]);
    expect(found(text, /font-size: (\d+)/g).map(Number).filter((n) => !sizes.has(n))).toEqual([]);
  });
  it.each(['ui/workspace-chat', 'ui/spatial-surface-system', 'ui/spatial-panel', 'ui/settings-system', 'menu', 'workspace'])(
    '%s names its colors and sizes instead of writing them out', (file) => {
      const text = readFileSync('src/' + file + '.ts', 'utf8');
      expect(found(text, /'(#[0-9a-f]{6})'/gi)).toEqual([]);
      expect(found(text, /fontSize: (\d+)/g)).toEqual([]);
    });
  it('keeps text readable in every state', () => {
    const { ink, muted, accent, danger, inset, raised, button, line, primaryHover, primaryPressed, onPrimary } = PALETTE;
    // The panel itself runs from #272727 up to #414141.
    for (const text of [ink, muted, accent]) for (const back of ['#272727', '#414141', inset, raised])
      expect(contrast(text, back), text + ' on ' + back).toBeGreaterThan(4.5);
    expect(contrast(danger, '#414141')).toBeGreaterThan(3);
    for (const back of [button, line]) expect(contrast(ink, back)).toBeGreaterThan(4.5);
    for (const back of [ink, primaryHover, primaryPressed]) expect(contrast(onPrimary, back)).toBeGreaterThan(7);
  });
  it('draws a button you cannot use fainter than one you can', () => {
    expect(contrast(PALETTE.offText, PALETTE.off)).toBeLessThan(contrast(PALETTE.ink, PALETTE.button));
    expect(luminance(PALETTE.off)).toBeLessThan(luminance(PALETTE.button));
  });
});
