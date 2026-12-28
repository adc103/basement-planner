// Shared helpers for emulator scenario tests (IWER via the IWSDK CLI).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createReadTransport, mutationTool, readTool } from './ci-read-transport.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The installed CLI directly: npx adds a few tenths of a second to each of
// the hundreds of calls a scenario makes.
const BIN = fileURLToPath(new URL('../node_modules/.bin/iwsdk', import.meta.url));
const DIRECT = existsSync(BIN);

const profile = new Map();
const profileOn=process.env.BP_CI_PROFILE==='1';
let fastReads, fastDisabled=false;
const fastOn=process.env.BP_FAST_READS==='1' && DIRECT;
process.on('exit',()=>{
  fastReads?.close();
  if(profileOn)console.log('CI command profile '+JSON.stringify([...profile.entries()].map(([command,v])=>({command,...v})).sort((a,b)=>b.ms-a.ms).slice(0,20)));
});
export function cli(args, input, { timeout = 60000 } = {}) {
  // browser run is profiled per script: its cost is the script's, not the command's.
  const start=performance.now(), command=args[0]==='browser'&&args[1]==='run'?'browser run '+String(args[2]).replace(/^scripts\//,''):args.slice(0,2).join(' ');
  let transport='cli';
  try {
    const name=fastOn&&!fastDisabled?readTool(args):undefined;
    if(name) {
      try {
        fastReads??=createReadTransport(BIN);
        const data=fastReads.read(name,input,timeout);
        transport='mcp';
        return data;
      } catch(e) {
        // Observations can safely be repeated; never replay a mutation.
        fastDisabled=true;fastReads?.close();
        console.warn('Persistent MCP reads unavailable; using CLI:',e.message);
      }
    }
    const change=fastOn&&!fastDisabled?mutationTool(args):undefined;
    if(change) {
      try {
        fastReads??=createReadTransport(BIN);
        const data=fastReads.read(change,input,timeout);
        transport='mcp';
        return data;
      } catch(e) {
        // Sent (or maybe sent): its outcome is unknown, so it must not be repeated.
        if(e.sent) throw new Error(`${args.join(' ')} over MCP: ${e.message}`);
        fastDisabled=true;fastReads?.close();
        console.warn('Persistent MCP calls unavailable; using CLI:',e.message);
      }
    }
    return cliProcess(args,input,timeout);
  } finally {
    if(profileOn){const key=transport+':'+command,v=profile.get(key)??{count:0,ms:0,maxMs:0};const ms=Math.round(performance.now()-start);v.count++;v.ms+=ms;v.maxMs=Math.max(v.maxMs,ms);profile.set(key,v);}
  }
}
function cliProcess(args,input,timeout) {
  const full = [...args];
  if (input !== undefined) full.push('--input-json', JSON.stringify(input));
  const out = DIRECT
    ? execFileSync(BIN, full, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout })
    : execFileSync('npx', ['@iwsdk/cli', ...full], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout });
  const json = JSON.parse(out);
  if (!json.ok) throw new Error(`${args.join(' ')}: ${out.slice(0, 400)}`);
  return json.data;
}

export async function ensureSession() {
  const status = cli(['dev', 'status']);
  let started = false;
  if (!status.state?.running) {
    cli(['dev', 'up', '--ai-mode', 'agent', '--allow-browser-automation'], undefined, { timeout: 180000 });
    started = true;
  }
  for (let i = 0; i < 60; i++) {
    if (cli(['dev', 'status']).state?.browserCommandReady) return started;
    await sleep(2000);
  }
  throw new Error('managed browser never became ready');
}

/**
 * Reload with an empty plan so scenarios start from a known state. Emulated
 * depth sensing is off unless `depth` is set: IWER computes it on the page
 * every frame, which under software rendering left the page answering about
 * once every 0.6 s and made every command wait for it.
 */
export async function freshApp({ depth = false } = {}) {
  process.env.BP_XROFF = depth ? '' : 'depth-sensing';
  cli(['browser', 'run', 'scripts/emulator-features.mjs']);
  cli(['browser', 'reload'], {});
  await sleep(750);
  // Reload is not proof that the runtime bridge and systems are ready.
  const deadline=Date.now()+20000;
  let app;
  while(Date.now()<deadline){
    try {
      if(cli(['dev','status']).state?.browserCommandReady){app=entity('AppState');break;}
    } catch { /* retry only readiness observations */ }
    await sleep(250);
  }
  if(app===undefined)throw Error('AppState did not become ready after reload');
  // Wait for the actual reset acknowledgement; never resend the mutation.
  cli(['ecs', 'set-component'], { entityIndex: app, componentId: 'AppState', field: 'resetRequested', value: true });
  const resetDeadline=Date.now()+15000;
  do {
    const snapshot=state(app);
    if(snapshot.resetRequested===false && snapshot.walls===0){await sleep(500);return app;}
    await sleep(250);
  } while(Date.now()<resetDeadline);
  throw Error('App reset did not complete');
}

export function entity(component) {
  const r = cli(['ecs', 'find'], { withComponents: [component] }).result;
  if (!r.total) throw new Error(`no entity with ${component}`);
  return r.entities[0].entityIndex;
}

export function state(index, component = 'AppState') {
  return cli(['ecs', 'query'], { entityIndex: index }).result.components.find((c) => c.componentId === component).values;
}

export function setState(index, field, value, component = 'AppState') {
  cli(['ecs', 'set-component'], { entityIndex: index, componentId: component, field, value });
}

export async function enterXR() {
  const s = cli(['xr', 'status']).result;
  if (!s.sessionActive) {
    cli(['xr', 'enter'], {});
    await sleep(2500);
  }
  // Hold the controllers where a person would: right in front, left low and aside.
  cli(['xr', 'set-input-mode'], { mode: input.device === 'hand-right' ? 'hand' : 'controller' });
  const kind = input.device === 'hand-right' ? 'hand' : 'controller';
  cli(['xr', 'set-transform'], { device: `${kind}-right`, position: { x: 0.2, y: 1.2, z: -0.1 } });
  cli(['xr', 'set-transform'], { device: `${kind}-left`, position: { x: -0.3, y: 1.0, z: -0.25 } });
  await sleep(300);
}

export async function aim(target, device = RIGHT) {
  cli(['xr', 'look-at'], { device, target: { x: target.x, y: target.y, z: target.z } });
  await sleep(120);
}

export const input = { device: process.env.INPUT === 'hand' ? 'hand-right' : 'controller-right' };
export const hands = process.env.INPUT === 'hand';
/** Emulated input device names for the current mode (INPUT=hand runs everything with hands). */
export const LEFT = hands ? 'hand-left' : 'controller-left';
export const RIGHT = hands ? 'hand-right' : 'controller-right';

export async function pinch(target, { hold = 0.12, after = 250 } = {}) {
  if (target) await aim(target, input.device);
  cli(['xr', 'select'], { device: input.device, duration: hold });
  await sleep(after);
}

/** Aim, squeeze, move the controller ray, and release a floating panel. */
export async function gripPanel(entityIndex, targetName, adjustDepth = false) {
  const target = targets().find(({ name }) => name === targetName);
  if (!target) throw new Error(`No panel target ${targetName} for grip`);
  const transform = () => state(entityIndex, 'Transform');
  const pose = () => transform().position;
  const squeeze = (value) => cli(['xr', 'set-gamepad-state'], { device: RIGHT, buttons: [{ index: 1, value }] });
  const stick = (value) => cli(['xr','set-gamepad-state'],{device:RIGHT,axes:[{index:1,value}]});
  const before = pose();
  const head = cli(['xr','get-transform'],{device:'headset'}).result.position;
  const reach = p => Math.hypot(p[0]-head.x,p[1]-head.y,p[2]-head.z);
  await aim(target.position);
  const { position, orientation } = cli(['xr', 'get-transform'], { device: RIGHT }).result;
  squeeze(1);
  let moved, finalHeld, heldOrientation, depthMovement = 0, pullMovement = 0, nativeGrabbed = false, upright=false, facing=0;
  try {
    await sleep(180);
    nativeGrabbed = cli(['ecs','query'],{entityIndex}).result.components.some(c=>c.componentId==='Grabbed');
    // Twist the controller around its pointing axis while moving it sideways.
    const c=Math.cos(.5),s=Math.sin(.5),q=orientation;
    const twisted={x:q.x*c+q.y*s,y:q.y*c-q.x*s,z:q.z*c+q.w*s,w:q.w*c-q.z*s};
    cli(['xr','set-transform'],{device:RIGHT,position:{...position,x:position.x+.2,y:position.y+.05},orientation:twisted});
    await sleep(220);
    moved=pose();finalHeld=moved;
    if(adjustDepth){
      stick(-1);await sleep(650);stick(0);await sleep(180);
      const pushed=pose();depthMovement=reach(pushed)-reach(moved);
      stick(1);await sleep(350);stick(0);await sleep(180);
      finalHeld=pose();pullMovement=reach(pushed)-reach(finalHeld);
    }
    heldOrientation=transform().orientation;
    const [qx,qy,qz,qw]=heldOrientation;
    const roll = Math.atan2(2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz));
    const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (qw * qx - qy * qz))));
    upright = Math.abs(roll) < .01 && Math.abs(pitch) <= Math.PI * 25 / 180 + .01;
    const dx = head.x - finalHeld[0], dz = head.z - finalHeld[2];
    const forwardX = 2 * (qx * qz + qw * qy), forwardZ = 1 - 2 * (qx * qx + qy * qy);
    facing = (forwardX * dx + forwardZ * dz) / (Math.hypot(dx, dz) * Math.hypot(forwardX, forwardZ) || 1);
  } finally {
    stick(0);squeeze(0);
    await sleep(160);
    cli(['xr','set-transform'],{device:RIGHT,position,orientation});
  }
  await sleep(160);
  const releasedPose=transform(),released=releasedPose.position;
  // Quaternion signs can differ without changing the orientation.
  const cosine=Math.abs(heldOrientation.reduce((sum,q,i)=>sum+q*releasedPose.orientation[i],0));
  const releasedRotation=2*Math.acos(Math.min(1,cosine));
  const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  return {nativeGrabbed,movement:distance(before,moved),releasedMovement:distance(finalHeld,released),releasedRotation,depthMovement,pullMovement,upright,facing,reach:reach(finalHeld)};
}

export function targets() {
  return cli(['xr', 'list-targets']).result.targets;
}

// Verify the exact SDK hit on a real UIKit control, including renderless
// labels and nested key children. The production router and cursor share it.
export async function aimPanelControl(name) {
  const target=targets().find(x=>x.name===name);
  if(!target)throw Error('No UI target '+name);
  await aim(target.position);
  await sleep(150);
  return cli(['browser','run','scripts/check-panel-pointer.mjs']).result;
}

// Deliberately release on the neighbouring key, reproducing the trigger
// dip on physical controllers. Only the initial key may be typed.
export async function pressKeyWithDrift(from,to) {
  const controls=targets(),a=controls.find(x=>x.name===from),b=controls.find(x=>x.name===to);
  if(!a||!b)throw Error('Missing typing drift targets '+from+' '+to);
  await aim(a.position);
  cli(['xr','set-select-value'],{device:RIGHT,value:1});
  try{await sleep(200);await aim(b.position);await sleep(200);}
  finally{cli(['xr','set-select-value'],{device:RIGHT,value:0});}
  await sleep(300);
}
// Moving wrist controls must be aimed at their current native hit, not a stale
// layout coordinate. Wait for the SDK to accept the intended target before
// pressing exactly once. A genuine occlusion or missed action still fails.
export async function clickWristControl(name) {
  let hit;
  const deadline=Date.now()+15000;
  do {
    const target=targets().find(t=>t.name===name);
    if(target){
      await aim(target.position);
      await sleep(150);
      hit=cli(['browser','run','scripts/check-panel-pointer.mjs']).result;
      if(hit.panel==='menu'&&hit.ancestors.includes(name)){
        // Keep the trigger down across slow software-rendered frames, then
        // release once; never retry a click that could have toggled state.
        cli(['xr','set-select-value'],{device:RIGHT,value:1});
        try{await sleep(300);}
        finally{cli(['xr','set-select-value'],{device:RIGHT,value:0});}
        await sleep(400);
        return;
      }
    }
    await sleep(150);
  }while(Date.now()<deadline);
  throw Error('Wrist control '+name+' did not receive a native hit: '+JSON.stringify(hit??null));
}

export async function clickUi(name) {
  // Panels can take a few frames to appear or re-lay out after a selection.
  let t;
  for (let i = 0; i < 8 && !t; i++) {
    t = targets().find((x) => x.name === name);
    if (!t) await sleep(250);
  }
  if (!t) throw new Error(`no UI target ${name}`);
  await pinch(t.position, { after: 400 });
}

// Open the companion tab before looking up capture or plan-file actions.
export function openPlanFiles() {
  const page = cli(['browser', 'snapshot'], {}).result.elements;
  const tab = page.find((e) => e.name === 'Layouts & files' && e.visible);
  if (!tab) throw new Error('The Layouts & files tab is not visible.');
  cli(['browser', 'interact'], { steps: [{ action: 'click', ref: tab.ref }] });
  return cli(['browser', 'snapshot'], {}).result.elements;
}

// The network, not the app. The SDK gets controller models from jsdelivr; an error page from there has no CORS
// header, so the browser reports it as a blocked fetch.
const OUTSIDE_FAILURE = /net::ERR_|Failed to load resource|^Access to fetch at 'https:\/\/cdn\.jsdelivr\.net\/npm\/@webxr-input-profiles\//;

export function errorsSinceReload() {
  const logs = cli(['browser', 'logs'], { count: 200 }).result;
  const since = Math.max(0, ...logs.filter((l) => l.kind === 'navigation').map((l) => l.timestamp));
  return logs
    .filter((l) => l.level === 'error' && l.timestamp > since && !OUTSIDE_FAILURE.test(l.message))
    .map((l) => l.message.slice(0, 300));
}

/** Milliseconds for a trivial command: a frozen main thread makes this time out. */
export function responsiveMs() {
  const t = Date.now();
  cli(['ecs', 'find'], { withComponents: ['AppState'] }, { timeout: 15000 });
  return Date.now() - t;
}

export function makeChecker() {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
    return ok;
  };
  return { check, results, failed: () => results.filter((r) => !r.ok).length };
}

/** Frames the app rendered over `ms`: zero means the XR frame loop froze. */
export async function framesOver(ms = 1000) {
  const stats = entity('DevStats');
  const a = state(stats, 'DevStats').frame;
  await sleep(ms);
  return state(stats, 'DevStats').frame - a;
}

export function resetWorst() {
  setState(entity('DevStats'), 'worstSystemMs', 0, 'DevStats');
}

export function worst() {
  const s = state(entity('DevStats'), 'DevStats');
  return `${s.worstSystemMs.toFixed(1)} ms in ${s.worstSystem}`;
}

/** Press and hold select, move the aim through `path`, then release. */
export async function dragAlong(path, { step = 150 } = {}) {
  await aim(path[0], input.device);
  // Let the smoothed ray settle on a small orb before pressing.
  await sleep(450);
  cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
  await sleep(250);
  for (const p of path.slice(1)) {
    await aim(p, input.device);
    await sleep(step);
  }
  cli(['xr', 'set-select-value'], { device: input.device, value: 0 });
  await sleep(300);
}

/** The selection's orbs (kind and room position), as drawn. */
export function orbs() {
  return cli(['browser', 'run', 'scripts/check-handles.mjs']).result;
}

/** The selection's move orb: pinch an object to select it, then hold this to move it. */
export function moveOrb() {
  const orb = orbs().find((o) => o.kind === 'object-move');
  if (!orb) throw new Error('The selection has no move orb: ' + JSON.stringify(orbs()));
  return { x: orb.x, y: orb.y, z: orb.z };
}

/** Which button of the open object tab has this name. */
export function objectButton(label) {
  const panel = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0].entityIndex;
  for (let i = 0; i < 12; i++) {
    const el = cli(['ui', 'inspect'], { entityIndex: panel, selector: `#obj-${i}-label` }).result.elements[0];
    if (el?.text === label && el.state.displayed !== false) return `obj-${i}`;
  }
  throw new Error(`No object called ${label} in this tab`);
}
/** With Add > Object open: go to a tab and pick by name. */
export async function pickObject(group, label) {
  await clickUi(`objects-${group}`);
  await clickUi(objectButton(label));
}
