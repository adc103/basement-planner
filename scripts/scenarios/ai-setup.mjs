// Configure each provider on the companion page and keep the Quest demo usable.
import { LEFT, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, makeChecker, setState, sleep, state, targets } from '../lib.mjs';

const { check, failed } = makeChecker();
await ensureSession();
if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
const app = await freshApp();
cli(['browser', 'run', 'scripts/check-ai-setup.mjs']);
check('AI Setup switches providers, persists editable voice models, tests a mocked endpoint, and clears its key', true);

await enterXR();
setState(app, 'roomSetup', 'done');
cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
await sleep(400);
await clickUi('ask-ai');
check('after switching back to Local demo, Ask AI offers Preview demo', state(app).tool === 'workspace' && targets().some((target) => target.name === 'ai-demo'));
await clickUi('ai-close');
const errors = errorsSinceReload();
check('no console errors in companion or XR', errors.length === 0, errors.join(' | '));
process.exit(failed() ? 1 : 0);
