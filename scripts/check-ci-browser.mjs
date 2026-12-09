// GitHub's hosted runner already ships Chromium's common system libraries.
// Verify the cached Playwright browser (including software WebGL) before using
// apt; install-deps is a fallback, not work for every shard on every run.
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true, channel: 'chromium',
  args: ['--enable-unsafe-swiftshader'] , timeout: 15000 });
try {
  const page = await browser.newPage();
  const webGL = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  if (!webGL) throw new Error('Chromium WebGL2 unavailable');
  console.log('Cached Chromium launches with WebGL2; OS dependencies are ready.');
} finally {
  await browser.close();
}
