import { readdirSync, readFileSync } from 'node:fs';
import { inter } from '@pmndrs/msdfonts/inter';
import { describe, expect, it } from 'vitest';
import { addCharacters, type FontInfo } from '../src/ui/panel-font';
import { headsetText } from '../src/ui/chat-format';

const font = structuredClone(Object.values(inter)[0]) as unknown as FontInfo;
addCharacters(font);
const drawn = new Set(font.chars.map((g) => g.char));
const missing = (text: string) => [...text].filter((c) => c !== '\n' && !drawn.has(c));

describe('characters on headset panels', () => {
  it('draws every character the panels are written with', () => {
    for (const file of readdirSync('public/ui').filter((f) => f.endsWith('.uikitml')))
      expect(missing(readFileSync('public/ui/' + file, 'utf8')), file).toEqual([]);
  });
  it('draws every character in the text the app writes', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !/^page|chat-format|panel-font|^ai.(prompt|voice)/.test(f));
    for (const file of files) {
      const text = readFileSync('src/' + file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$|\s\/\/ .*$/gm, '');
      expect(missing(text), file).toEqual([]);
    }
  });
  it('draws names typed on a phone and keeps one entry per character', () => {
    expect(missing('Alec’s café – 6′ × 8″ “den”…')).toEqual([]);
    expect(drawn.size).toBe(font.chars.length);
  });
  it('spells out or drops what has no close shape in replies', () => {
    expect(headsetText('✅ Fits: 3½ in ≥ 3 in → good 👍🏽 ± 1')).toBe('Fits: 3 1/2 in >= 3 in -> good +/- 1');
    expect(headsetText('90° ok, #1 *2')).toBe('90° ok, #1 *2');
  });
});
