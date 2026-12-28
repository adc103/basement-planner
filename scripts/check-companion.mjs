// Browser half of the XR smoke test. ECS state cannot verify DOM hit targets.
import assert from 'node:assert/strict';

export default async function checkCompanion({ page, frame }) {
  const runtime = frame ?? page;
  const enter = runtime.locator('#enter-mr');
  const scene = runtime.locator('#scene-container');
  const companion = runtime.locator('#companion');
  await enter.waitFor({ state: 'visible' });
  if (await runtime.locator('.plan-start').isVisible()) {
    assert.equal(await scene.isVisible(), false, 'Nothing to preview before there is a plan');
  } else {
    const canvas = scene.locator('canvas').first();
    await canvas.waitFor({ state: 'visible' });
    const [room, panel] = await Promise.all([canvas.boundingBox(), companion.boundingBox()]);
    assert.ok(room && panel, 'The canvas and companion have visible bounds');
    const overlaps = room.x < panel.x + panel.width && panel.x < room.x + room.width &&
      room.y < panel.y + panel.height && panel.y < room.y + room.height;
    assert.ok(!overlaps, 'The companion stays outside the desktop canvas');
    const hitCanvas = await canvas.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    assert.ok(hitCanvas, 'The desktop canvas can receive pointer input');
  }
  if (await runtime.locator('.plan-start').isVisible()) {
    assert.equal(await runtime.locator('#plan-exports').isVisible(), false, 'Empty plans hide exports');
    assert.equal(await runtime.locator('#plan-takeoff').isVisible(), false, 'Empty plans hide zero quantities');
  }
  await enter.click();
  await companion.waitFor({ state: 'visible' });
  await runtime.locator('body[data-immersive]').waitFor({ state: 'attached' });
  // IWER draws its own immersive canvas over the browser while XR is active.
  // Check the real companion DOM underneath it and exercise its tab handlers.
  await runtime.locator('#tab-ai').evaluate(el=>el.click());
  await runtime.locator('#ai-setup-form').waitFor({state:'visible'});
  await runtime.locator('#tab-plan').evaluate(el=>el.click());
  await runtime.locator('#plan-svg').waitFor({state:'visible'});
  assert.equal(await companion.isVisible(),true,'Companion stays available during AR');
  return { canvasReachable: true, enteredFromCompanion: true };
}
