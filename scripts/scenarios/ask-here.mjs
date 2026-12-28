// Ask here: point at something and ask; the answer shows as a card where you
// asked, not in the chat panel. Speech is replaced by typed text
// (workspaceVoiceCommand "ask-here:<text>"); the provider is the browser-local
// stub from check-live-ai-workspace.mjs, so no key, network or microphone is needed.
import {
  LEFT,
  aimPanelControl,
  aim,
  cli,
  clickUi,
  enterXR,
  ensureSession,
  errorsSinceReload,
  freshApp,
  makeChecker,
  pinch,
  setState,
  sleep,
  state,
  targets,
} from '../lib.mjs';

const { check, failed } = makeChecker();
const browser = (action, prompt = '') => {
  process.env.BP_SCENARIO_AI_ACTION = action;
  process.env.BP_SCENARIO_AI_PROMPT = prompt;
  return cli(['browser', 'run', 'scripts/check-live-ai-workspace.mjs', '--timeout', '35000'], undefined, {
    timeout: 45000,
  }).result;
};
const waitUntil = async (predicate, timeout = 30000) => {
  const deadline = Date.now() + timeout;
  do {
    if (predicate()) return true;
    await sleep(300);
  } while (Date.now() < deadline);
  return false;
};
const card = () => {
  const panel = cli(['ecs', 'find'], { namePattern: '^Spatial AI Surface$' }).result.entities[0];
  const text = (selector) =>
    cli(['ui', 'inspect'], { entityIndex: panel.entityIndex, selector }).result.elements[0]?.text;
  return { title: text('#spatial-surface-title'), note: text('#spatial-surface-status') };
};
const ask = (text) => setState(app, 'workspaceVoiceCommand', 'ask-here:' + text);

await ensureSession();
if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
const app = await freshApp();
try {
  browser('install');
  setState(app, 'startOverRequested', true);
  await waitUntil(() => !state(app).startOverRequested);
  setState(app, 'demoRequested', true);
  await sleep(450);
  await enterXR();
  setState(app, 'roomSetup', 'done');
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });
  setState(app, 'tool', 'select');
  await sleep(300);

  // Point at the planned wall ahead and ask about "this wall".
  await aim({ x: 0.6, y: 1.2, z: -1.02 });
  ask('Make this wall 106 inches');
  const answered = await waitUntil(() => browser('status').calls.length === 1 && browser('surface-state').active);
  const [call] = browser('status').calls;
  check(
    'the request carries what you pointed at and a mark where the ray landed',
    answered && call?.selected === 'wall' && call.marks.includes('point'),
    JSON.stringify({ selected: call?.selected, marks: call?.marks }),
  );
  check('the chat panel stays closed', !state(app).workspaceOpen, String(state(app).workspaceOpen));
  await sleep(500);
  let c = card();
  check(
    'the answer shows as a card: the proposal as its title, the reply under it',
    c.title === 'Set wall to 106 inches' && c.note === 'I suggest 106 inches.',
    JSON.stringify(c),
  );
  check(
    'the mark used for the request is gone again',
    state(app).workspaceMarkCount === 0,
    String(state(app).workspaceMarkCount),
  );
  const apply = targets().find((t) => /^spatial-action-/.test(t.name));
  check(
    'the card offers Apply',
    !!apply,
    targets()
      .map((t) => t.name)
      .filter((n) => n.startsWith('spatial'))
      .join(' '),
  );
  if (apply) await clickUi(apply.name);
  await sleep(500);
  check(
    'Apply on the card applies the change',
    !browser('surface-state').active && /Applied|applied/.test(state(app).message + card().note),
    `${state(app).message} | ${card().note}`,
  );

  // A plain question gets a card too, with the model's own card when it sends one.
  ask('Pick a favorite paint color');
  await waitUntil(() => browser('status').calls.length === 2);
  await sleep(800);
  c = card();
  check(
    "the model's own card shows, with the reply under its title",
    c.title === 'Recommended color' && c.note === 'I would pick sage.',
    JSON.stringify(c),
  );

  // With hands the right hand is on the wrist button, so where you look is what you mean.
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
  await sleep(400);
  const onWrist = await aimPanelControl('ask-ai');
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0.6, y: 1.2, z: -1.02 } });
  await sleep(300);
  ask('Make this wall 106 inches');
  await waitUntil(() => browser('status').calls.length === 3);
  const gazed = browser('status').calls[2];
  check(
    'with the hand on the wrist, the wall you look at is what you mean',
    onWrist.panel === 'menu' && gazed?.selected === 'wall' && gazed.marks.includes('point'),
    JSON.stringify({ pointer: onWrist.panel, selected: gazed?.selected, marks: gazed?.marks }),
  );

  // The plan check: a proposal the model stands by keeps its problems in view.
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });
  ask('Stack two crates here');
  await waitUntil(() => browser('surface-state').active && /^Check:/.test(card().note ?? ''));
  c = card();
  check(
    'overlapping furniture is flagged on the card and pointed out in the room',
    /^Check: The crate [ab] overlaps the crate [ab]\./.test(c.note ?? '') && browser('presence').focus,
    JSON.stringify({ note: c.note, presence: browser('presence') }),
  );

  // A long plain answer: its first sentences on the card, and Chat opens the whole reply.
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });
  await aim({ x: 0.6, y: 1.2, z: -1.02 });
  const before = browser('status').calls.length;
  ask('Describe this wall');
  await waitUntil(() => browser('status').calls.length === before + 1 && /^The wall is/.test(card().note ?? ''));
  const actions = targets().filter((t) => /^spatial-action-/.test(t.name));
  check('a plain answer gets OK and Chat', actions.length === 2, actions.map((t) => t.name).join(' '));
  if (actions.length) await clickUi(actions.at(-1).name);
  check('Chat opens the panel with the whole reply', await waitUntil(() => state(app).workspaceOpen, 5000));

  // Hands have no Y button: Point and talk in the window does the same. There is no microphone here, so
  // this stops at the attempt to listen.
  const has = (name) => targets().some((t) => t.name === name);
  check('the open window offers Point and talk', await waitUntil(() => has('ai-point'), 5000));
  if (process.env.SHOTS) cli(['browser', 'screenshot', '--output-file', process.env.SHOTS + '-chat.png'], {});
  await clickUi('ai-point');
  check('it clears the window out of the way', await waitUntil(() => state(app).workspaceMarking && !has('ai-transcript'), 5000), state(app).message);
  await pinch({ x: 0.6, y: 1.2, z: -1.02 }, { after: 0 });
  check('one press picks the spot and starts listening', await waitUntil(() => !state(app).workspaceMarking &&
    /Listening|icrophone|catch that|record/.test(state(app).message), 8000), state(app).message);
  check('the window comes back', await waitUntil(() => has('ai-transcript'), 5000));

  const errors = errorsSinceReload();
  check('no console errors', errors.length === 0, errors.join(' | '));
} finally {
  try {
    browser('restore');
  } catch {
    /* best effort */
  }
}
process.exit(failed() ? 1 : 0);
