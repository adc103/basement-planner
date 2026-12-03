// Does the app draw a Hyperscape scan like Hyperscape? Renders the same views in
// the hyperscape-spz-tools viewer (the reference: Hyperscape's decoding and
// RayQuadratic kernel, reverse-engineered) and with Spark as the app uses it,
// then reports the difference and writes a contact sheet.
//
//   SPZ=path/to/scan.spz VIEWER=path/to/hyperscape-spz-tools/viewer node scripts/splat-compare/compare.mjs
//
// Real scans are photos of a home: keep them out of git. MODES=app,spark adds
// Spark's own reading of the file (standard SPZ, Gaussian kernel) for contrast.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { serve } from './serve.mjs';

const repo = new URL('../../', import.meta.url).pathname;
const SPZ = process.env.SPZ;
const VIEWER = process.env.VIEWER ?? `${repo}../adc103/hyperscape-spz-tools/viewer/`;
const OUT = process.env.OUT ?? '/tmp/splat-compare';
if (!SPZ) throw new Error('Set SPZ to a Hyperscape .spz file');
mkdirSync(OUT, { recursive: true });

let W = 640, H = 480;
const size = { w: W, h: H };
const server = await serve({
  port: 8790,
  roots: { '/viewer/': VIEWER, '/nm/': `${repo}node_modules/`, '/src/': `${repo}src/`, '/scan.spz': SPZ, '/': new URL('./', import.meta.url).pathname },
});
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const views = JSON.parse(process.argv[2] ?? 'null');

async function viewer(poses) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.on('pageerror', (e) => console.log('viewer error', e.message));
  await page.goto('http://localhost:8790/viewer/desktop.html');
  await page.setInputFiles('#file', SPZ);
  await page.waitForFunction(() => typeof model !== 'undefined' && model && model.pivot, null, { timeout: 180000 });
  await page.evaluate(([w, h]) => {
    // Fixed-size canvas, no distance-based detail (Spark draws everything), Mip-Splatting as Hyperscape does.
    document.getElementById('lod').checked = false;
    document.getElementById('lod').dispatchEvent(new Event('change'));
    document.getElementById('stats').style.display = 'none';
    const c = document.getElementById('view');
    c.parentElement.style.cssText = `width:${w}px;height:${h}px;flex:none`;
  }, [W, H]);
  const box = await page.locator('#view').boundingBox();
  size.w = Math.round(box.width);
  size.h = Math.round(box.height);
  console.log('viewer canvas', size.w, size.h);
  const out = [];
  const pivot = await page.evaluate(() => model.pivot);
  for (const p of poses(pivot)) {
    await page.evaluate((p) => setPose(p.eye, p.yaw, p.pitch, p.fov), p);
    await page.waitForTimeout(2500);
    const file = `${OUT}/viewer-${out.length}.png`;
    await page.locator('#view').screenshot({ path: file });
    out.push({ file, pose: p });
  }
  await page.close();
  return out;
}

async function spark(mode, shots) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', (e) => console.log('spark error', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('spark console', m.text()));
  await page.goto('http://localhost:8790/spark.html');
  await page.waitForFunction(() => window.ready);
  const t0 = Date.now();
  const n = await page.evaluate(([mode, w, h]) => window.run({ mode, w, h }), [mode, W, H]);
  console.log(`${mode}: ${n} splats, ${Date.now() - t0} ms to load`);
  const out = [];
  for (const s of shots) {
    await page.evaluate((p) => window.view(p), s.pose);
    const file = `${OUT}/${mode}-${out.length}.png`;
    await page.locator('canvas').screenshot({ path: file });
    out.push(file);
  }
  await page.close();
  return out;
}

async function pixels(file) {
  return sharp(file).resize(W, H, { fit: 'fill' }).removeAlpha().raw().toBuffer();
}
/** Mean absolute difference (0-255) and PSNR. */
async function diff(a, b) {
  const [x, y] = await Promise.all([pixels(a), pixels(b)]);
  let sum = 0, sq = 0;
  for (let i = 0; i < x.length; i++) {
    const d = x[i] - y[i];
    sum += Math.abs(d);
    sq += d * d;
  }
  const mse = sq / x.length;
  return { mad: sum / x.length, psnr: 10 * Math.log10((255 * 255) / mse) };
}

const poses = (pivot) => views ?? [
  { eye: pivot, yaw: 135, pitch: -4, fov: 85 },
  { eye: pivot, yaw: 45, pitch: -4, fov: 85 },
  { eye: pivot, yaw: -60, pitch: -10, fov: 85 },
];
const ref = await viewer(poses);
W = size.w;
H = size.h;
const modes = (process.env.MODES ?? 'app').split(',');
const results = {};
for (const m of modes) results[m] = await spark(m, ref);
for (let i = 0; i < ref.length; i++) {
  const row = [];
  for (const m of modes) {
    const d = await diff(ref[i].file, results[m][i]);
    row.push(`${m}: ${d.mad.toFixed(1)} avg diff, ${d.psnr.toFixed(1)} dB`);
  }
  console.log(`view ${i} (yaw ${ref[i].pose.yaw}):`, row.join(' | '));
}
// Contact sheet: one row per view, reference first.
const cols = [ref.map((r) => r.file), ...modes.map((m) => results[m])];
const tw = 320, th = 240;
const tiles = [];
for (let i = 0; i < ref.length; i++)
  for (let c = 0; c < cols.length; c++)
    tiles.push({ input: await sharp(cols[c][i]).resize(tw, th, { fit: 'fill' }).toBuffer(), left: c * tw, top: i * th });
await sharp({ create: { width: tw * cols.length, height: th * ref.length, channels: 3, background: '#000' } }).composite(tiles).jpeg({ quality: 80 }).toFile(`${OUT}/sheet.jpg`);
console.log(`${OUT}/sheet.jpg: columns = viewer (reference), ${modes.join(', ')}`);
await browser.close();
server.close();
