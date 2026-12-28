// The first-time guide: three steps done for real (open the menu, add a wall,
// move it), then a closing card. Also: Skip ends it, and Settings shows it again.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, aim, setState, sleep, state, targets, LEFT, RIGHT } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
const st = () => state(app);
const pose = (device, position) => cli(['xr', 'set-transform'], { device, position });
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (test()) return true;
  return false;
};
const panel = cli(['ecs', 'find'], { namePattern: '^Welcome Panel$' }).result.entities[0].entityIndex;
const textOf = (sel) => cli(['ui', 'inspect'], { entityIndex: panel, selector: sel }).result.elements?.[0]?.text ?? '';
const has = (name) => targets().some((t) => t.name === name);
const shot = (name) => process.env.SHOTS && cli(['browser', 'screenshot', '--output-file', `${process.env.SHOTS}-${name}.png`], {});

setState(app, 'roomSetup', 'done');
await sleep(500);
check('someone who has seen the steps is not shown them again', st().firstSteps === 0 && !has('start-ok'));

pose('headset', { x: 0, y: 1.6, z: 2 });
cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.2, z: -1 } });
pose(LEFT, { x: -0.5, y: 0.7, z: 2 });
pose(RIGHT, { x: 0.2, y: 1.2, z: 1.75 });
await until(() => !st().menuShown);
setState(app, 'firstSteps', 1);
check('step 1 asks for the menu', (await until(() => has('start-ok'))) && textOf('#welcome-heading') === 'Open your menu', textOf('#welcome-heading'));
await sleep(400); shot('1');

pose(LEFT, { x: -0.1, y: 1.4, z: 1.6 });
check('raising the wrist moves on to adding a wall', await until(() => st().firstSteps === 2), `step ${st().firstSteps}`);
await sleep(400); shot('2');
await clickUi('group-add');
await clickUi('tool-walls');
pose(LEFT, { x: -0.5, y: 0.7, z: 2 });
check('with the tool on it says where to point', await until(() => /floor/.test(textOf('#welcome-body'))), textOf('#welcome-body'));
await sleep(400); shot('2b');
const walls = st().walls;
await pinch({ x: -1, y: 0, z: 0 });
await aim({ x: 1, y: 0, z: 0 });
await sleep(300);
await pinch({ x: 1, y: 0, z: 0 });
check('a wall moves on to the last step', await until(() => st().walls > walls && st().firstSteps === 3), `step ${st().firstSteps}`);
check('which first says to stop drawing', await until(() => /Done/.test(textOf('#welcome-body'))), textOf('#welcome-body'));
setState(app, 'tool', 'select');
await sleep(300);
await pinch({ x: 0.5, y: 1.2, z: 0 });
check('then how to move the selected wall', st().selectedKind === 'wall' && await until(() => /let go/.test(textOf('#welcome-body'))), textOf('#welcome-body'));
await sleep(400); shot('3');

await aim({ x: 0, y: 0.914, z: 0 }, RIGHT);
await sleep(300);
cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
await sleep(400);
for (const z of [-0.05, -0.15, -0.3, -0.45]) {
  await aim({ x: 0, y: 0.914, z }, RIGHT);
  await sleep(250);
}
cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
check('moving it finishes the steps', await until(() => st().firstSteps === 4), `step ${st().firstSteps} ${st().selectionInfo}`);
check('and says so', await until(() => textOf('#welcome-eyebrow') === 'ALL SET'));
await sleep(400); shot('4');
await clickUi('start-ok');
check('Done puts the card away', await until(() => st().firstSteps === 0 && !has('start-ok')));

setState(app, 'selectedKind', 'none');
setState(app, 'settingsOpen', true);
await until(() => has('settings-first-steps'));
await sleep(400); shot('settings');
await clickUi('settings-first-steps');
check('Settings shows them again', await until(() => st().firstSteps === 1 && !st().settingsOpen && has('start-ok')));
await clickUi('start-ok');
check('Skip ends them', await until(() => st().firstSteps === 0 && !has('start-ok')));

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
