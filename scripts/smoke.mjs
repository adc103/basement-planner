#!/usr/bin/env node
// Emulator smoke test: start the app headless in IWER (IWSDK's browser XR
// emulator), enter an AR session, and check the app booted cleanly.
// Run with `npm run smoke`. Exits non-zero on the first failed check.
import { cli, sleep } from './lib.mjs';
import { createReadTransport } from './ci-read-transport.mjs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) {
    finish(1);
  }
};
let startedHere = false;
function finish(code) {
  if (startedHere) {
    try {
      cli(['dev', 'down']);
    } catch {
      /* already down */
    }
  }
  process.exit(code);
}

try {
  const status = cli(['dev', 'status']);
  if (!status.state?.running) {
    cli(['dev', 'up', '--ai-mode', 'agent', '--allow-browser-automation'], undefined, { timeout: 180000 });
    startedHere = true;
  }
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = cli(['dev', 'status']).state?.browserCommandReady === true;
    if (!ready) await sleep(2000);
  }
  check('managed browser ready', ready);

  cli(['browser', 'reload'], {});
  await sleep(4000);

  const stats = cli(['ecs', 'find'], { withComponents: ['DevStats'] }).result;
  check('DevStats entity exists', stats.total === 1);

  const panel = cli(['ecs', 'find'], { namePattern: '^Welcome Panel$' }).result;
  check('welcome panel placed', panel.total === 1);
  const enterBtn = cli(['ui', 'inspect'], { entityIndex: panel.entities[0].entityIndex, selector: '#xr-button' }).result;
  check('Enter AR button shown on the flat page', enterBtn.elements?.[0]?.state?.displayed === true);

  // Validate the new transport against the exact same SDK observations before
  // relying on it for scenario assertions. This is a read-only parity check.
  if (process.env.BP_VALIDATE_FAST_READS === '1') {
    const transport = createReadTransport(fileURLToPath(new URL('../node_modules/.bin/iwsdk', import.meta.url)));
    let parity = false, timing = '';
    try {
      const query = { withComponents:['AppState'] };
      const slowStart=performance.now();
      const slow=cli(['ecs','find'],query).result;
      const slowMs=performance.now()-slowStart;
      const fast=transport.read('ecs_find_entities',query).result;
      const entityIndex=slow.entities[0]?.entityIndex;
      if(!Number.isInteger(entityIndex))throw Error('AppState missing');
      const select = {entityIndex};
      const native=cli(['ecs','query'],select).result.components.find(c=>c.componentId==='AppState').values;
      const readStart=performance.now();
      const remote=transport.read('ecs_query_entity',select).result.components.find(c=>c.componentId==='AppState').values;
      const fastMs=performance.now()-readStart;
      const ui=transport.read('ui_inspect',{entityIndex:panel.entities[0].entityIndex,selector:'#xr-button'}).result;
      const stable = values=>({tool:values.tool,walls:values.walls,selectedKind:values.selectedKind});
      parity = slow.total===1 && fast.total===1 && fast.entities[0]?.entityIndex===entityIndex &&
        isDeepStrictEqual(stable(native),stable(remote)) && ui.elements?.[0]?.id===enterBtn.elements?.[0]?.id &&
        ui.elements?.[0]?.state?.displayed===true;
      timing=`CLI find ${Math.round(slowMs)}ms; warm MCP query ${Math.round(fastMs)}ms`;
    } finally { transport.close(); }
    check('persistent MCP reads match live CLI ECS and UI observations', parity, timing);
  }
  if (startedHere) {
    cli(['browser', 'run', 'scripts/check-wall-replay.mjs'], undefined, { timeout: 45000 });
    check('wall lab passive reconstruction and ZIP replay', true);
    cli(['browser', 'run', 'scripts/check-companion.mjs'], undefined, { timeout: 45000 });
    check('desktop canvas is reachable and Enter mixed reality starts the session', true);
  } else {
    console.log('note  reusing a runtime; checking XR entry through the SDK rather than the companion button');
    cli(['xr', 'enter'], {});
  }
  await sleep(2000);
  const xr = cli(['xr', 'status']).result;
  check('AR session active', xr.sessionActive === true && xr.sessionMode === 'immersive-ar', xr.sessionMode);
  // Quest asks for a room-scale or stationary boundary when bounded-floor is requested; we never use one.
  check('no boundary requested (no bounded-floor)', !xr.enabledFeatures?.includes('bounded-floor'), xr.enabledFeatures?.join(','));
  check('floor-level space (local-floor)', xr.enabledFeatures?.includes('local-floor'));
  for (const f of ['hand-tracking', 'anchors', 'hit-test', 'plane-detection', 'mesh-detection']) {
    check(`XR feature ${f}`, xr.enabledFeatures?.includes(f));
  }

  const logs = cli(['browser', 'logs'], { count: 200 }).result;
  // Failed downloads (controller models from a CDN) depend on the network the
  // test runs on, not on the app, so they are reported but do not fail it.
  const isNetwork = (m) => /net::ERR_|Failed to load resource/.test(m);
  // The log survives reloads, so only count errors after the last navigation.
  const since = Math.max(0, ...logs.filter((l) => l.kind === 'navigation').map((l) => l.timestamp));
  const allErrors = logs
    .filter((l) => l.level === 'error' && l.timestamp > since)
    .map((l) => l.message.slice(0, 200));
  const errors = allErrors.filter((m) => !isNetwork(m));
  const network = allErrors.length - errors.length;
  if (network) console.log(`note  ${network} network errors ignored (offline environment?)`);
  check('no console errors', errors.length === 0, errors.join(' | '));

  try {
    cli(['xr', 'exit'], {});
  } catch {
    /* session may already be gone */
  }
  console.log(`\n${results.length} checks passed`);
  finish(0);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  finish(1);
}
