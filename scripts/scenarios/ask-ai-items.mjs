// Ask AI for furniture: from the object picker, and one tap to turn a plain item into a detailed one.
import { cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, LEFT, makeChecker, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
const until = async (test, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) if (test()) return true;
  return false;
};
const stub = (action) => {
  process.env.BP_SCENARIO_AI_ACTION = action;
  return cli(['browser', 'run', 'scripts/check-live-ai-workspace.mjs', '--timeout', '35000'], undefined, { timeout: 45000 }).result;
};
const item = (id) => {
  process.env.BP_ITEM = id;
  try { return cli(['browser', 'run', 'scripts/seed-furniture.mjs']).result; } finally { delete process.env.BP_ITEM; }
};
await ensureSession();
if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
const app = await freshApp();
try {
  stub('install');
  await enterXR();
  setState(app, 'roomSetup', 'done');
  cli(['browser', 'run', 'scripts/seed-furniture.mjs']);
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0.2 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 0.7, z: -2.6 } });
  const find = (name) => cli(['ecs', 'find'], { namePattern: name }).result.entities[0].entityIndex;
  const el = (panel, id) => cli(['ui', 'inspect'], { entityIndex: panel, selector: `#${id}` }).result.elements[0];
  const inspector = find('^Inspector$'), workspace = find('^AI Workspace$');

  setState(app, 'tool', 'select');
  setState(app, 'selectedId', 'isle');
  setState(app, 'selectedKind', 'fixture');
  await sleep(500);
  check('a built-in item offers to be made realistic', el(inspector, 'insp-realistic')?.state.displayed === true);
  await clickUi('item-finish-open');
  await clickUi('fin-tab-2');
  await clickUi('fin-1');
  const before = item('isle').saved;
  check('it has a finish of your own', before.partMaterials?.top === 'look-marble', JSON.stringify(before.partMaterials));
  await clickUi('insp-realistic');
  check('one tap asks, and the detailed one shows in its place', await until(() => item('isle').shown?.assetId === 'isle-real'), el(workspace, 'ai-status')?.text);
  const { saved, shown } = item('isle');
  check('as a preview: the plan still has the plain one', saved.assetId === 'island');
  check('at the same size, place and turn', ['x', 'y', 'yaw', 'width', 'depth', 'height'].every((k) => shown[k] === before[k]), JSON.stringify(shown));
  check('wearing the finish you chose', shown.partMaterials?.top === 'look-marble', JSON.stringify(shown.partMaterials));
  await clickUi('ai-proposal-apply');
  check('Apply keeps it', await until(() => item('isle').saved.assetId === 'isle-real'));
  setState(app, 'tool', 'select');
  setState(app, 'workspaceOpen', false);
  setState(app, 'selectedId', 'isle');
  setState(app, 'selectedKind', 'fixture');
  await sleep(600);
  check('a detailed item does not offer it again', el(inspector, 'insp-realistic')?.state.displayed !== true);
  await clickUi('item-finish-open');
  check('and can still be finished part by part', el(inspector, 'fin-part-0-label')?.text === 'Top' && el(inspector, 'fin-part-1-label')?.text === 'Cabinet', el(inspector, 'fin-part-1-label')?.text);
  await clickUi('insp-close');

  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.25 } });
  await sleep(500);
  await clickUi('group-add');
  await clickUi('tool-objects');
  await clickUi('objects-yours');
  const menu = find('^Menu$');
  check('the detailed island is in Yours, ready to place again', el(menu, 'obj-0-label')?.text === 'Island', el(menu, 'obj-0-label')?.text);
  await clickUi('objects-ask');
  check('the picker opens Ask AI with a sentence started', await until(() => state(app).workspaceOpen && /Make me/.test(el(workspace, 'ai-transcript-label')?.text ?? '')), el(workspace, 'ai-transcript-label')?.text);
  const errors = errorsSinceReload();
  check('no console errors', errors.length === 0, errors.join(' | '));
} finally {
  stub('restore');
}
process.exit(failed() ? 1 : 0);
