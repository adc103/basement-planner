// @ts-ignore: node types aren't in the app's tsconfig; vitest runs this under Node.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('build config', () => {
  it('does not keep names (it breaks fflate unzip workers: big capture ZIPs read as "not a ZIP")', () => {
    const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
    expect(config).not.toMatch(/keepNames\s*:\s*true/);
  });
});
