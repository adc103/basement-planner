/**
 * The panel font has plain letters, digits and a few accents. It draws a white box for anything else, which
 * reads as a broken icon. These characters are drawn with the nearest shape it has, in every panel and for
 * every name you type. Longer spellings (three dots, fractions) and emoji are headsetText's job.
 */
interface Glyph { id: number; char: string; yoffset: number }
export interface FontInfo { chars: Glyph[] }

/** [character, drawn as, raised by this much of the font's 44 px] */
const SAME_SHAPE: readonly (readonly [string, string, number?])[] = [
  ['\u2018', "'"], ['\u2019', "'"], ['\u2032', "'"], ['\u201c', '"'], ['\u201d', '"'], ['\u2033', '"'],
  ['\u2010', '-'], ['\u2011', '-'], ['\u2012', '-'], ['\u2013', '-'], ['\u2014', '-'], ['\u2212', '-'],
  ['\u00b7', '.', 11], ['\u2022', '.', 11], ['\u2026', '.'],
  ['\u00d7', 'x'], ['\u2248', '~'], ['\u2265', '>'], ['\u2264', '<'], ['\u2192', '>'], ['\u2190', '<'],
  ['\u00a0', ' '], ['\u202f', ' '], ['\u2009', ' '], ['\t', ' '],
];

export function addCharacters(font: FontInfo): void {
  const have = new Map(font.chars.map((g) => [g.char, g]));
  const add = (char: string, like: string, raise = 0): void => {
    const glyph = have.get(like);
    if (!glyph || have.has(char)) return;
    const copy = { ...glyph, id: char.codePointAt(0)!, char, yoffset: glyph.yoffset - raise };
    have.set(char, copy);
    font.chars.push(copy);
  };
  for (const [char, like, raise] of SAME_SHAPE) add(char, like, raise);
  // Accented letters, as the letter.
  for (let code = 0xc0; code < 0x180; code++) {
    const char = String.fromCodePoint(code), base = char.normalize('NFD')[0];
    if (base !== char) add(char, base);
  }
}

export function drawMoreCharacters(): void {
  void import('@pmndrs/msdfonts/inter')
    .then(({ inter }) => Object.values(inter).forEach((font) => addCharacters(font as unknown as FontInfo)))
    .catch(console.error);
}
