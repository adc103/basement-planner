// Place three matching pieces on an empty floor, then move the middle piece.
import { aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, moveOrb, pinch, RIGHT, setState, sleep, state } from '../lib.mjs';
const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
setState(app, 'roomSetup', 'done');
setState(app, 'objectPreset', 'custom-box');
const read = () => cli(['browser','run','scripts/check-spatial-polish.mjs']).result;
const point = async (x, z) => {
  await aim({ x, y: 0, z });
  await sleep(450);
};
for (const x of [-1.2, 1.2]) {
  setState(app, 'tool', 'place');
  await point(x, -2.2);
  // A slow runner needs longer than a fixed pause for the outline to arrive.
  for (let i = 0; i < 20; i++) {
    const p = read().floorPreview;
    if (p?.visible && Math.abs(p.position[0] - x) < .1) break;
    await sleep(250);
  }
  await pinch(null, { after: 550 });
  check('placed outer piece', state(app).selectedKind === 'fixture', state(app).message);
  await clickUi('insp-close');
}
setState(app, 'tool', 'place');
await point(.018, -2.18);
const preview = read();
check('two equal gaps plus a centerline are drawn', preview.alignment?.visible && preview.alignment.vertices === 14,
  JSON.stringify(preview.alignment));
check('preview is centered in the row', Math.abs(preview.floorPreview.position[0]) < .01 &&
  Math.abs(preview.floorPreview.position[2] + 2.2) < .01, JSON.stringify(preview.floorPreview.position));
await point(.24, -1.8);
check('pulling away clears guides', !read().alignment.visible);
await point(.018, -2.18);
await pinch(null, { after: 550 });
const placed = state(app).selectionInfo.split(',').map(Number);
check('commit uses the displayed pose and clears the guide', Math.abs(placed[0]) < .4 &&
  Math.abs(placed[1] * .0254 + 2.2) < .01 && !read().alignment.visible, JSON.stringify(placed));
const orb = moveOrb();
await aim(orb);
await sleep(500);
const hold = value => cli(['xr','set-select-value'], { device: RIGHT, value });
hold(1);
await sleep(350);
await aim({ ...orb, x: orb.x + .25 });
await sleep(600);
const moving = read();
check('a move draws a capped distance line', moving.ruler?.visible && moving.ruler.vertices === 6, JSON.stringify(moving.ruler));
check('a drag along the row retains its centerline', moving.alignment.visible && moving.alignment.vertices === 2,
  JSON.stringify(moving.alignment));
await aim(orb);
await sleep(650);
check('returning between neighbours restores equal spacing', read().alignment.vertices === 14 && read().alignment.visible);
hold(0);
await sleep(500);
const dropped = read();
check('dropping the piece removes both guides', !dropped.alignment.visible && !dropped.ruler.visible);
const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
