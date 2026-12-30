// Exercise the actual lab page with synthetic data only. No Quest exports in CI.
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';

export default async function checkWallReplay({ page, frame }) {
  const runtime = frame ?? page;
  const lab = await page.context().newPage();
  try {
    await lab.goto(new URL('./walls.html', runtime.url()).href, { waitUntil: 'domcontentloaded' });
    await lab.locator('#display').selectOption('raw');
    assert.equal(await lab.locator('#display').inputValue(),'raw');
    await lab.locator('#replay').click();
    const pose = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1.65,0,1];
    const projection = [1,0,0,0, 0,1,0,0, 0,0,-1,-1, 0,0,-.2,0];
    const pictures = [100,200,300].map((at,i) => ({
      at, head: pose, pose, projection, width: 80, height: 80, start: i*80*80*4, buffer: false,
    }));
    const depth = new Uint8Array(3*80*80*4);
    for (let i=0;i<depth.length;i+=4) { depth[i]=208; depth[i+1]=7; }
    const events = [{ at: 150, start: { p:[0,2,-2], n:[0,1], h:2 } }];
    const json = JSON.stringify({ pictures, events, walls:[], ceiling:2.4, report:{ flip:true } });
    const buffer = Buffer.from(zipSync({ 'walls.json': strToU8(json), 'depth.bin':depth }));
    await lab.locator('#archive').setInputFiles({ name:'room.zip', mimeType:'application/zip', buffer });
    await lab.locator('#inspect').waitFor({ state:'visible' });
    await lab.locator('#freeze').click();
    assert.equal(await lab.locator('#slice').isChecked(),true);
    await lab.locator('#forward').click();
    assert.match(await lab.locator('#clock').innerText(),/2 of 3/);
    assert.match(await lab.locator('#phase').innerText(),/Measuring/);
    await lab.locator('#tape').fill('150');
    assert.match(await lab.locator('#errors').innerText(),/Absolute error/);
    await lab.setViewportSize({ width:390, height:850 });
    assert.ok(await lab.locator('#viewer').evaluate(el => el.scrollWidth <= el.clientWidth+1));
    await lab.locator('#closeLab').click();
  } finally { await lab.close(); }
}
