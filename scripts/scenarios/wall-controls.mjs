// A real wall's own controls: the panel says where its thickness came from
// (one face seen: assumed), Thickness... sets it exactly and keeps the face
// the scan saw where it is, and Move by... slides it a typed distance away
// from you (or toward you). Refusals keep the keypad open with the reason.
import { clickUi, cli, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, pinch, setState, sleep, state } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
const app = await freshApp();
await enterXR();
for (let i = 0; i < 24 && state(app).roomSetup !== 'found'; i++) await sleep(250);
await clickUi('start-import');
for (let i = 0; i < 16 && state(app).walls < 4; i++) await sleep(250);
check('room imported', state(app).walls === 4, `${state(app).walls}`);
setState(app, 'tool', 'select');
await sleep(300);
// The emulator room's back wall is at z = -3.4 m; pinch above the imported fixtures.
await pinch({ x: -1.6, y: 2.45, z: -3.4 });
await sleep(400);
check('a real wall is selected', state(app).selectedKind === 'wall', state(app).selectedKind);
const info = () => {
  const panel = cli(['ecs', 'find'], { namePattern: 'inspector' }).result.entities[0];
  const m = JSON.stringify(cli(['ui', 'inspect'], { entityIndex: panel.entityIndex, selector: '#insp-info' }).result).match(/"text":"((?:[^"\\]|\\.)*)"/);
  return m ? JSON.parse(`"${m[1]}"`) : '';
};
check('the panel says the thickness is assumed (one face seen)', /assumed: only one face seen/.test(info()), info());
const across = () => Number(state(app).selectionInfo.split(',')[1]);
const y0 = across();

const type = async (keys) => {
  for (const k of keys) await clickUi(k);
};
await clickUi('wall-thick');
await type(['k1', 'k1', 'kspace', 'k1', 'kslash', 'k2', 'kok']);
await sleep(300);
const y1 = across();
check('Thickness... sets it exactly', /11 1\/2" thick, set by you/.test(info()), info());
// The seen plane must stay fixed as thickness increases. The emulator's
// stock plane orientation differs from Quest's, so thickness growth direction
// is independent of the direction away from the viewer.
check('and the face the scan saw stays put (the centre line moves back half the change)', Math.abs(y1 - y0 - 1.75) < 0.01, `${y0} -> ${y1}`);

await clickUi('wall-move');
await type(['k3', 'kok']);
await sleep(300);
const y2 = across();
check('Move by... 3 in slides it 3 in away from you', Math.abs(y2 - y1 + 3) < 0.01 && /away from you/.test(state(app).message), `${y1} -> ${y2}; ${state(app).message}`);
await clickUi('wall-move');
await clickUi('kflip');
await type(['k3', 'kok']);
await sleep(300);
check('and toward you brings it back', Math.abs(across() - y1) < 0.01, `${y2} -> ${across()}`);

const errors = errorsSinceReload();
check('no console errors', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
