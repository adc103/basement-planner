// Run the actual live workspace through the headset UI with a browser-local
// provider stub. No credential, network service, or camera is needed.
import { LEFT, RIGHT, aim, cli, clickUi, enterXR, ensureSession, errorsSinceReload, freshApp, gripPanel, hands, makeChecker, pinch, setState, sleep, state, targets } from '../lib.mjs';
import { execFileSync } from 'node:child_process';
import { aiWorkspaceParts } from '../ai-workspace-parts.mjs';

const part = process.argv.find(arg=>arg.startsWith('--part='))?.slice(7);
if (!part) {
  // Preserve the direct entry point: run every independent part, even if one fails.
  let failedParts=0;
  for (const name of aiWorkspaceParts) {
    console.log(`\n# ai-workspace:${name}`);
    try { execFileSync(process.execPath,[new URL(import.meta.url).pathname,'--part='+name],{stdio:'inherit',timeout:15*60_000}); }
    catch (error) { failedParts++; console.error(`Failed AI workspace part ${name}:`,error.message); }
  }
  process.exit(failedParts?1:0);
}
if (!aiWorkspaceParts.includes(part)) throw Error('Invalid AI workspace part: '+part);

const { check, failed } = makeChecker();
const browser = (action, prompt = '') => {
  process.env.BP_SCENARIO_AI_ACTION = action;
  process.env.BP_SCENARIO_AI_PROMPT = prompt;
  const retryable = ['install', 'phase-two', 'status', 'unnamed-floor', 'marks','materials','hidden','wall-colors'].includes(action);
  const budget = action === 'loading-fixture' ? 75000 : 35000;
  const args = ['browser', 'run', 'scripts/check-live-ai-workspace.mjs', '--timeout', String(budget)];
  try {
    return cli(args, undefined, { timeout: budget + 10000 }).result;
  } catch (error) {
    // The managed browser can briefly miss a command during a software-rendered frame.
    if (retryable && (error.code === 'ETIMEDOUT' || String(error.stderr ?? error.message).includes('timed out'))) {
      return cli(args, undefined, { timeout: budget + 10000 }).result;
    }
    throw new Error(`AI scenario browser action "${action}" failed`, { cause: error });
  }
};
const spatial = () => cli(['browser', 'run', 'scripts/check-spatial-polish.mjs']).result;
const shown = (id) => targets().some(({ name }) => name === id);
const waitUntil = async (predicate, timeout = 30000) => {
  const deadline = Date.now() + timeout;
  do {
    if (predicate()) return true;
    await sleep(300);
  } while (Date.now() < deadline);
  return false;
};
const wrist = async () => {
  cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.1, y: 1.3, z: -0.45 } });
  await sleep(400);
};
const layout = (entityIndex, selector) => cli(['ui', 'inspect'], { entityIndex, selector }).result;
const inspect = (entityIndex, selector) => layout(entityIndex, selector).elements[0];
const send = async (prompt) => {
  const typed = browser('type', prompt).typed;
  if (typed !== prompt) throw new Error('The workspace input did not receive the test prompt');
  await clickUi('ai-send');
};

await ensureSession();
if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
const app = await freshApp();

try {
  browser('install');
  if (part === 'artifacts') {
    const isolated = browser('check-sandbox');
    check('opaque-origin worker isolates scripts and enforces timeout and triangle budget', isolated.isolated && isolated.timedOut && isolated.rejectedOverflow);
  }
  // Clear plan variants and any scan left by another scenario sharing a runner.
  setState(app,'startOverRequested',true);
  if (!await waitUntil(()=>!state(app).startOverRequested&&!state(app).captureLoaded)) throw Error('Could not reset plan and capture');
  if (part !== 'layout' && part !== 'camera') setState(app,'demoRequested',true);
  await sleep(450);
  await enterXR();
  setState(app, 'roomSetup', 'done');
  cli(['xr', 'set-transform'], { device: 'headset', position: { x: 0, y: 1.6, z: 0 } });
  cli(['xr', 'look-at'], { device: 'headset', target: { x: 0, y: 1.5, z: -2 } });

  if (part === 'artifacts') {
    const loading = browser('loading-fixture');
    const near = (a,b)=>Math.abs(a-b)<.005;
    check('unprepared script proposal shows exact translucent bounds while compiling', loading.placeholder && loading.before.outline &&
      near(loading.before.opacity,.17) && near(loading.before.size[0],24*.0254) && near(loading.before.size[1],30*.0254) &&
      near(loading.before.size[2],18*.0254) && near(loading.before.yaw,-.25), JSON.stringify(loading));
    check('moving and rotating a pending fixture keeps its edited pose after the solid model swaps in',
      loading.compiled && loading.placeholderRemoved && !loading.committed && loading.moved.x===42 && loading.moved.width===32 &&
      near(loading.after.position[0],42*.0254) && near(loading.after.position[2],-80*.0254) &&
      near(loading.after.yaw,-.75) && near(loading.after.scale[0],32*.0254/24), JSON.stringify(loading));
  }
  if (part !== 'layout' && part !== 'camera') {
    setState(app,'tool','select');
    await pinch({ x: 0.6, y: 1.2, z: -1.02 });
    check('a planned wall is selected', state(app).selectedKind === 'wall', state(app).selectedKind);
  }
  await wrist();
  await clickUi('ask-ai');
  const workspace = cli(['ecs', 'find'], { namePattern: '^AI Workspace$' }).result.entities[0].entityIndex;
  const hasFollower = () => cli(['ecs', 'query'], { entityIndex: workspace }).result.components.some(c => c.componentId === 'Follower');
  const followLabel = () => inspect(workspace, '#ai-follow-label')?.text;
  const menu = cli(['ecs', 'find'], { namePattern: '^Menu$' }).result.entities[0].entityIndex;
  const replies = () => layout(workspace, '.chat-assistant-copy').elements;
  const users = () => layout(workspace, '.chat-user-copy').elements;
  const status = () => inspect(workspace, '#ai-status')?.text;
  const cardHeight = () => layout(workspace, '#ai-thread').panel.computedSize?.height;
  const summary = () => inspect(menu, '#menu-status')?.text;

  if (part !== 'conversation' && browser('status').voiceReplies) await clickUi('ai-voice');

  if (part === 'surfaces') {
    const id=state(app).selectedId;
    await send('Explore paint colors');
    const panel=cli(['ecs','find'],{namePattern:'^Spatial AI Surface
    browser('camera-enable');
    await send('Look at this wall');
    await wrist();
    check('AI camera action opens the viewfinder and exposes cancel', await waitUntil(() =>
      state(app).activeToolMode === 'workspace-camera' && shown('ai-camera-cancel')));
    await clickUi('ai-camera-cancel');
    check('Cancelling the AI-opened camera returns to chat', await waitUntil(() => !state(app).workspaceCamera && shown('ai-send')));
    await clickUi('ai-walk-talk');
    await wrist();
    check('Walk & Talk offers Camera and Mark', await waitUntil(() => shown('walk-camera') && shown('walk-mark')));
    await clickUi('walk-camera');
    check('Wrist Camera opens the shared viewfinder', await waitUntil(() =>
      state(app).activeToolMode === 'workspace-camera' && shown('ai-camera-cancel') && !shown('walk-mark')));
    cli(['xr', 'set-transform'], { device: LEFT, position: { x: -.3, y: .9, z: -.1 } });
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    check('Shutter attaches a photo and returns to Walk & Talk', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspacePhotoCount === 1 && shown('walk-camera') && !shown('ai-send')));
    await clickUi('walk-mark');
    check('Wrist Mark enters surface marking', await waitUntil(() => state(app).activeToolMode === 'workspace-mark'));
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    await clickUi('ai-mark-done');
    check('Done marking returns to Walk & Talk with a saved mark', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspaceMarkCount === 1 && shown('walk-mark') && !shown('ai-send')));
    check('Walk & Talk still allows selection and offers Clear marks', state(app).activeToolMode === 'select' && shown('walk-clear-marks'));
    await clickUi('walk-clear-marks');
    check('Clear marks removes the saved mark without opening chat', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspaceMarkCount === 0 && !shown('walk-clear-marks')));
    await clickUi('walk-mark');
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    await clickUi('ai-mark-done');
    await clickUi('walk-open-chat');
    await send('Make this wall 106 inches');
    check('Voice replies send spoken guidance with the photo and mark', await waitUntil(() => {
      const call = browser('status').calls.at(-1);
      return call?.prompt === 'Make this wall 106 inches' && call.spoken && call.images.length === 1 && call.marks.length === 1;
    }));
    await clickUi('ai-walk-talk');
    await wrist();
    await clickUi('proposal-apply');
    check('Wrist Apply clears the saved mark and keeps Walk & Talk active', await waitUntil(() =>
      state(app).workspaceMarkCount === 0 && state(app).workspaceWalkTalk && state(app).message.startsWith('Proposal applied')) && !browser('marks').visible);
  }

  if (part === 'conversation') {
    check('Follow is off by default', !hasFollower() && followLabel() === 'Follow off');
    await clickUi('ai-follow');
    check('Follow attaches PivotY and updates the label', hasFollower() && followLabel() === 'Follow on' &&
      cli(['ecs','query'],{entityIndex:workspace}).result.components.find(c=>c.componentId==='Follower')?.values.behavior === 'pivot-y');
    await clickUi('ai-follow');
    check('Follow off removes the native follower', !hasFollower() && followLabel() === 'Follow off');
    const panel = layout(workspace, '#ai-body').panel.computedSize;
    const body = inspect(workspace, '#ai-body');
    const thread = inspect(workspace, '#ai-thread');
    check('the native body and thread occupy the panel width', panel.width === 920 &&
      Math.abs(body.layout.size[0] - panel.width) < 3 && thread.layout.size[0] >= panel.width - 34, JSON.stringify({ panel, body: body.layout.size, thread: thread.layout.size }));
    await clickUi('ai-size-toggle');
    check('compact mode fits 700 px', await waitUntil(()=>layout(workspace,'#ai-body').panel.computedSize?.width===700));
    await clickUi('ai-size-toggle');
    check('wide mode restores 920 px', await waitUntil(()=>layout(workspace,'#ai-body').panel.computedSize?.width===920));
    const emptyHeight = cardHeight();
    await aim(targets().find(({ name }) => name === 'ai-transcript').position);
    check('aiming at Ask AI takes priority over the room pointer', state(app).hoveredPanel === 'workspace' && !state(app).roomPointerActive);

    check('live mode hides Preview demo and the empty New chat control', !shown('ai-demo') && !shown('ai-new-chat'));
    check('live chat exposes Speak and voice reply controls', shown('ai-speak') && shown('ai-voice'));
    const initialVoice=browser('status').voiceReplies;
    await clickUi('ai-voice');
    check('voice reply toggle persists to this browser', browser('status').voiceReplies === !initialVoice);
    if (browser('status').voiceReplies) await clickUi('ai-voice');
    await pinch({ x: 0.6, y: 1.2, z: -1.02 });
    check('neutral select while chat is open creates no marks', state(app).workspaceMarkCount === 0 && state(app).selectedKind === 'wall');
    await clickUi('ai-mark');
    await wrist();
    check('Mark surface hides the central chat and shows the return control', state(app).workspaceMarking && shown('ai-mark-done') && !shown('ai-transcript'));
    cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.1 } });
    await sleep(300);
    await aim({ x: -0.52, y: 1.25, z: -1.02 });
    check('Mark surface provides a visible ring before selecting', spatial().reticle?.visible === true);
    await pinch({ x: -0.52, y: 1.25, z: -1.02 });
    await aim({ x: -0.92, y: 1.0, z: -1.02 });
    cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
    await sleep(300);
    await aim({ x: -0.55, y: 1.0, z: -1.02 });
    await aim({ x: -0.65, y: 1.25, z: -1.02 });
    cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
    await sleep(300);
    const markStatus = browser('marks');
    check('point and drag create two visible spatial marks while the chat is hidden', state(app).workspaceMarkCount === 2 && markStatus.visible && markStatus.vertices > 0, JSON.stringify(markStatus));
    await wrist();
    await clickUi('ai-mark-done');
    check('Done marking restores chat and retains the marks', !state(app).workspaceMarking && shown('ai-transcript') && state(app).workspaceMarkCount === 2);
    await send('Make this wall 106 inches');

    let { calls, transcript } = browser('status');
    check('live Send forwards the text, selected wall, point and area trace in JSON mode',
      calls.length === 1 && calls[0].prompt === 'Make this wall 106 inches'
        && calls[0].model === 'mock-vision' && calls[0].authenticated && calls[0].jsonMode
        && calls[0].stream && calls[0].viewer?.position.length===3 && calls[0].selected === 'wall' && calls[0].height === 96 && calls[0].marks.join() === 'point,area');
    check('after preview shows spatial delta badges',browser('presence').diff);
    check('Send shows the reply, clears the input and opens proposal review',
      replies().some((reply) => reply.text === 'I suggest 106 inches.') && transcript === '' && shown('ai-proposal-apply') && shown('ai-new-chat'));
    await clickUi('ai-walk-talk');
    await wrist();
    check('Walk & Talk hides chat, enables voice and exposes wrist review',state(app).workspaceWalkTalk&&!shown('ai-send')&&shown('walk-mic')&&shown('walk-open-chat')&&shown('proposal-apply')&&shown('proposal-discard')&&browser('status').voiceReplies);
    await clickUi('walk-open-chat');
    check('Open chat restores composer and review',!state(app).workspaceWalkTalk&&shown('ai-send')&&shown('ai-proposal-apply'));
    if(browser('status').voiceReplies)await clickUi('ai-voice');
    const headerActions=['ai-walk-talk','ai-follow','ai-voice','ai-size-toggle','ai-new-chat','ai-close'].map(id=>inspect(workspace,'#'+id));
    check('Ask AI action row fits without wrapping or clipping',headerActions.every(el=>el?.state.visible&&!el.state.clipped&&Math.abs(el.layout.relativeCenter[1]-headerActions[0].layout.relativeCenter[1])<2)&&!inspect(workspace,'#ai-title').state.clipped);
    await clickUi('ai-size-toggle');
    check('compact header actions remain within the panel',await waitUntil(()=>['ai-walk-talk','ai-follow','ai-voice','ai-size-toggle','ai-new-chat','ai-close'].every(id=>!inspect(workspace,'#'+id)?.state.clipped)));
    await clickUi('ai-size-toggle');
    const userBubble = inspect(workspace, '.chat-user-bubble');
    check('user messages align right and the assistant wraps without horizontal clipping', userBubble.layout.relativeCenter[0] > 0 &&
      replies()[0]?.state.clipped === false, JSON.stringify(userBubble.layout));
    const clear = inspect(workspace, '#ai-clear');
    const camera = inspect(workspace, '#ai-look');
    check('Clear mark and Camera remain on a single unclipped toolbar row', !clear.state.clipped && !camera.state.clipped &&
      Math.abs(clear.layout.size[1] - camera.layout.size[1]) < 2 && Math.abs(clear.layout.relativeCenter[1] - camera.layout.relativeCenter[1]) < 2);
    check('the request appears above the first response', inspect(workspace, '.chat-user-copy')?.text === 'Make this wall 106 inches');

    await clickUi('ai-edit-message-1');
    const recalled = browser('status');
    check('tapping the sent user message reopens the keyboard with the original prompt', recalled.focused && recalled.transcript === 'Make this wall 106 inches');
    browser('type', '');
    await clickUi('ai-close');
    check('the dock keeps the proposal summary after Close', summary() === 'Set wall to 106 inches', summary());
    await clickUi('proposal-revise');
    await clickUi('ai-mark');
    await wrist();
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    check('marking remains available with an active proposal', state(app).workspaceMarkCount === 3);
    await wrist();
    await clickUi('ai-mark-done');
    await send('Make it 110 inches instead');
    ({ calls } = browser('status'));
    check('Revise sends conversation history and the active preview against the unchanged base wall',
      calls.length === 2 && calls[1].priorSummary === 'Set wall to 106 inches' && calls[1].height === 96
        && calls[1].history[0]?.content === 'Make this wall 106 inches'
        && calls[1].history[1]?.content === 'I suggest 106 inches.');
    check('the revised preview replaces the first one', replies().some((reply) => reply.text === 'I suggest 110 inches.'));
    await clickUi('ai-proposal-apply');
    check('Apply commits the revision as an undoable change', /^Proposal applied/.test(state(app).message) && state(app).canUndo);

    check('applying proposal hides spatial delta badges',!browser('presence').diff);
    check('inline Apply keeps the chat available', shown('ai-new-chat') && !shown('ai-proposal-apply'));
    await clickUi('ai-new-chat');
    check('New chat asks before clearing', shown('ai-new-chat') && replies().length > 0);
    await clickUi('ai-new-chat');
    check('Confirming New chat clears the thread', !shown('ai-new-chat') && replies().length === 0);
    await send('How tall is the wall now?');
    ({ calls, transcript } = browser('status'));
    check('a fresh question reads the committed height and produces only a reply',
      calls.length === 3 && calls[2].height === 110 && calls[2].history.length === 0 && !calls[2].priorSummary
        && transcript === '' && replies()[0]?.text === 'The wall is 110 inches tall.' && !shown('proposal-apply'));
    const tail = () => replies().find((reply) => reply.text === 'End of the layout notes.');
    await waitUntil(()=>!!tail());
    check('the fixed conversation area keeps the composer visible for an unusually long reply',
      layout(workspace, '#ai-thread').panel.computedSize?.width === 920 &&
        cardHeight() === emptyHeight && shown('ai-send')
        && replies()[1]?.text.startsWith('Detail 1') && tail()?.state.clipped, JSON.stringify({width:layout(workspace,'#ai-thread').panel.computedSize?.width,emptyHeight,height:cardHeight(),send:shown('ai-send'),detail:replies()[1]?.text?.slice(0,30),clipped:tail()?.state.clipped}));
    if (!hands) {
      const heading = () => replies().find((reply) => reply.text === 'The wall is 110 inches tall.');
      await aim(targets().find(({ name }) => name === 'ai-later').position);
      cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 1 }] });
      await sleep(650);
      cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 0 }] });
      check('thumbstick Y scrolls the hovered chat', heading()?.state.clipped === true);
    }
    for (let i = 0; i < 8 && tail()?.state.clipped && !inspect(workspace, '#ai-later').state.disabled; i++) await clickUi('ai-later');
    check('Later reveals the end of a long answer', tail()?.state.visible === true);
    await clickUi('ai-earlier');
    check('Earlier scrolls back through the answer', inspect(workspace, '#ai-later').state.disabled === false);

    await send('Summarize that in a few points.');
    check('the short structured reply is visible when it arrives', await waitUntil(()=>{const title=replies().find(r=>r.text==='Wall summary'),end=replies().find(r=>r.text==='End of the summary.');return title?.state.visible&&!title.state.clipped&&end?.state.visible&&!end.state.clipped;}));
  }

  if (part === 'reasoning') {
    await send('Hold this request until Stop');
    check('the pending request leaves no duplicate draft in the composer', inspect(workspace, '#ai-transcript-label')?.text === 'Waiting for reply...' && browser('status').transcript === '');
    check('a pending request shows Thinking and a Stop control without Send or Speak', status()?.startsWith('Thinking...') && shown('ai-stop') && !shown('ai-send') && !shown('ai-speak'), status());
    check('pending request shows an in-world anchor',browser('presence').thinking);
    check('streaming thought shows a status dot before any reasoning tokens',layout(workspace,'.chat-thought-dot').elements.at(-1)?.state.visible===true);
    await clickUi('ai-stop');
    check('thinking beacon fades out on Stop',await waitUntil(()=>!browser('presence').thinking,2500));
    check('Stop aborts the fetch and leaves the draft available', browser('status').calls.find((call) => call.prompt === 'Hold this request until Stop')?.canceled === true
      && browser('status').transcript === 'Hold this request until Stop' && shown('ai-send'));

    const stopped = 'Hold this request until Stop';
    check('Stop removes the aborted bubble', !users().some((entry) => entry.text === stopped));
    await send(stopped);
    check('resending the restored draft adds exactly one user bubble and receives a reply',
      await waitUntil(()=>users().filter((entry) => entry.text === stopped).length === 1 && replies().some((entry) => entry.text === 'Ready to continue.')));

    await send('Stream a thought');
    const thought = () => layout(workspace, '.chat-thought-copy').elements.at(-1);
    const thoughtLabel = () => layout(workspace, '.chat-thought-label').elements.at(-1);
    const thoughtToggle = () => layout(workspace, '.chat-thought-toggle-label').elements.at(-1);
    check('provider reasoning streams inside the assistant turn', await waitUntil(()=>thought()?.text?.includes('Checking doorway clearance') && thought()?.state.visible));
    browser('finish-reasoning');
    check('inline thought collapses when the streamed reply arrives', await waitUntil(() => thoughtLabel()?.text.startsWith('Thought for') && thoughtLabel()?.text.includes('steps') && !thought()?.state.visible && replies().some(r=>r.text==='The clearance looks good in the recorded plan.')));
    check('spatial reply highlights the relevant wall',browser('presence').focus);
    // Finalizing a streamed thought collapses its box and schedules a scroll
    // after Yoga layout. Wait for that position before sampling XR targets.
    await sleep(450);
    const pill = layout(workspace, '.chat-thought-pill').elements.at(-1);
    const targetBefore = targets().find(t=>t.name===pill.id);
    await clickUi(pill.id);
    check('completed thought expands on click', await waitUntil(() => thoughtToggle()?.text === 'Hide' && layout(workspace,'.chat-thought-step-copy').elements.some(e=>e.text?.includes('Checking doorway clearance')), 2500),
      JSON.stringify({ pill: layout(workspace, '#' + pill.id).elements[0], targetBefore, label: thoughtLabel(), thought: thought() }));
    const step=layout(workspace,'.chat-thought-step').elements.find(e=>e.state.visible&&!e.state.clipped);
    check('individual reasoning step is available',!!step);
    if(step){await clickUi(step.id);check('individual reasoning details expand',layout(workspace,'.chat-thought-step-copy').elements.some(e=>e.state.visible));}
    await sleep(450);
    await clickUi(pill.id);
    check('completed thought collapses again on click', await waitUntil(() => thoughtToggle()?.text === 'Show' && !thought()?.state.visible, 2500));
    await sleep(450);
    const messages = inspect(workspace, '#ai-messages');
    const finalBubble = layout(workspace, '.chat-assistant-bubble').elements.at(-1);
    // The bubble's relativeCenter is relative to its messages container.
    const clearance = finalBubble.layout.relativeCenter[1] + (messages.layout.size[1] - finalBubble.layout.size[1]) / 2;
    const padding = Number.parseFloat(spatial().messagesPadding);
    check('last message has generous bottom clearance', padding >= 32 && clearance >= 32 && !finalBubble.state.clipped,
      JSON.stringify({ padding, clearance, messages: messages.layout, bubble: finalBubble.layout }));

    await send('Make this wall 106 inches');
    await clickUi('ai-proposal-discard');
    check('inline Discard clears the review while keeping chat open', !shown('ai-proposal-apply') && shown('ai-send') && /discarded/i.test(status() ?? ''));
    await send('Hold this request until Close');
    await clickUi('ai-close');
    check('closing chat keeps the request active and exposes wrist progress', await waitUntil(()=>shown('ai-background-stop')) &&
      !browser('status').calls.find(call=>call.prompt==='Hold this request until Close')?.canceled);
    await clickUi('ask-ai');
    check('reopening chat returns to the same pending turn', await waitUntil(()=>shown('ai-stop')));
    await clickUi('ai-stop');
    check('explicit Stop cancels the same request after reopening', browser('status').calls.find((call) => call.prompt === 'Hold this request until Close')?.canceled === true);
    await send('Hold this request until XR ends');
    cli(['xr', 'exit'], {});
    await sleep(300);
    check('leaving XR preserves the pending fetch', !browser('status').calls.find((call) => call.prompt === 'Hold this request until XR ends')?.canceled);

    await enterXR();
    await wrist();
    setState(app, 'startOverRequested', true);
    await sleep(450);
    await clickUi('ask-ai');
    check('confirmed Start over clears chat and cancels its pending turn', !shown('ai-new-chat') && browser('status').transcript === '' &&
      browser('status').calls.find(call => call.prompt === 'Hold this request until XR ends')?.canceled === true);
    await clickUi('ai-start-takeoff');
    check('quick starter immediately sends its own prompt', browser('status').calls.some((call) => call.prompt === 'Material takeoff'));
    if (!await waitUntil(() => shown('ai-send'))) throw Error('Quick starter did not complete before the floor edit.');
  }

  if (part === 'artifacts') {
    const phaseTwo = 'Add a chair and finish the studio';
    await send(phaseTwo);
    await sleep(1500);
    const after = browser('phase-two');
    check('Script furniture renders solid and previews the ceiling without committing the fixture or model',
      after.modelParts === 1 && after.solid && after.ceilingVertices > 0 && !after.activeHasFixture && !after.activeHasModel && shown('ai-proposal-save-variant'), JSON.stringify(after));
    const chair = cli(['ecs','find'],{namePattern:'^FixtureModel:phase-two-chair$'}).result.entities[0];
    const chairComponents = chair && cli(['ecs','query'],{entityIndex:chair.entityIndex}).result.components;
    check('modeled floor furniture carries soft depth and a native contact shadow',
      chairComponents?.some(c=>c.componentId==='ContactShadow' && Math.abs(c.values.opacity-.55)<.001) &&
      chairComponents?.some(c=>c.componentId==='DepthOccludable' && c.values.mode==='MinMaxSoftOcclusion') && after.contactShadow);
    await clickUi('ai-proposal-compare');
    check('active artifact lets the bottom bar own proposal actions',
      layout(workspace, '.chat-artifact-preview').elements.at(-1)?.state.displayed === false &&
      !targets().some(({ name }) => /^ai-artifact-(apply|compare|discard)-/.test(name)) &&
      shown('ai-proposal-apply') && shown('ai-proposal-compare') && shown('ai-proposal-discard'));
    const before = browser('phase-two');
    check('Show before restores the committed model and ceiling', before.modelParts === 0 && before.ceilingVertices === 0);
    await clickUi('ai-proposal-compare');
    check('Show after restores the same preview', browser('phase-two').modelParts === 1);
    await clickUi('ai-proposal-compare');
    await clickUi('ai-proposal-save-variant');
    const savedVariant = browser('phase-two');
    check('Save variant stores After even while showing Before, and refreshes the Companion picker',
      savedVariant.active === 'original' && !savedVariant.activeHasFixture && !savedVariant.activeHasModel &&
        savedVariant.savedFixture?.assetId === 'phase-two-oak-chair' && savedVariant.savedRoom?.ceilingType === 'drop' &&
        savedVariant.pickerRefreshed && /^Saved as variant/.test(state(app).message) && !shown('proposal-apply'), JSON.stringify(savedVariant));

    const artifact=layout(workspace,'.chat-artifact').elements.at(-1);
    check('saved proposal has a chat artifact card',!!artifact);
    const previewButton=layout(workspace,'.chat-artifact-preview').elements.at(-1);
    // Earlier card may extend below the viewport: scroll to its controls.
    check('artifact offers Preview in room',!!previewButton);
    if(previewButton){
      for(let i=0;i<4&&!shown(previewButton.id);i++)await clickUi('ai-later');
      await clickUi(previewButton.id);
      check('saved artifact reopens its proposal',await waitUntil(()=>shown('ai-proposal-apply')));
      await clickUi('ai-proposal-discard');
    }
  }

  if (part === 'materials') {
    browser('attach-files');
    check('reference image attached for material matching',await waitUntil(()=>state(app).workspacePhotoCount===1));
    await send('Match the oak sample to the wall and room floor');
    check('AI custom material previews as PBR on both wall and room floor',await waitUntil(()=>{const m=browser('materials');return m.wallRendered&&m.floorRendered&&m.room&&!m.committed;}));
    check('material artifact includes a human-readable material chip',layout(workspace,'.chat-artifact-chip').elements.some(e=>e.text==='Warm White Oak') && browser('status').calls.at(-1).images.length===1);
    await clickUi('ai-proposal-compare');
    check('Show before removes the custom material preview',await waitUntil(()=>!browser('materials').defined&&!browser('materials').wallRendered));
    await clickUi('ai-proposal-compare');
    check('Show after restores the custom finish',await waitUntil(()=>browser('materials').wallRendered&&browser('materials').floorRendered));
    await clickUi('ai-proposal-apply');
    check('Apply commits the reusable material and both references',await waitUntil(()=>{const m=browser('materials');return m.committed&&m.wall&&m.room;}));
  }

  if(part==='colors'){
    browser('seed-color-cutout');
    setState(app,'showRealWalls',false);setState(app,'showPlanWalls',false);
    await send('Paint the wall navy and the cutout magenta');
    check('Workspace preview shows opaque navy paint and magenta trim with no cutout wireframe',await waitUntil(()=>{const c=browser('wall-colors');return c.wallOpaque&&c.realOpaque&&!c.cutoutVisible&&c.trimMagenta&&state(app).tool==='workspace';}));
    await clickUi('ai-proposal-compare');
    check('Before hides proposed wall and cutout colors',await waitUntil(()=>{const c=browser('wall-colors');return !c.wallOpaque&&!c.cutoutVisible&&!c.trimMagenta;}));
    await clickUi('ai-proposal-compare');
    await clickUi('ai-proposal-apply');
    check('Apply makes both affected wall layers visible',await waitUntil(()=>state(app).showRealWalls&&state(app).showPlanWalls&&browser('wall-colors').trimMagenta));
  }

  if(part==='hidden'){
    browser('seed-hidden-finish');
    setState(app, 'showFloorFinishes', false);
    await send('Hide the coffee table in this corner');
    check('no-scan hide previews a planned-finish portal without an unselected wireframe',await waitUntil(()=>{const h=browser('hidden');return h.region&&h.mask&&!h.border&&h.planes&&!h.committed&&!state(app).showFloorFinishes;}));
    check('hide reply reports the no-scan protection and material-free capture context',status()?.includes('No scan loaded')&&browser('status').calls.at(-1).hasCapture===false&&layout(workspace,'.chat-artifact-chip').elements.some(e=>e.text==='Hide: Coffee table'));
    await clickUi('ai-proposal-compare');
    check('Show before restores the physical view',await waitUntil(()=>!browser('hidden').mask&&!browser('hidden').region));
    await clickUi('ai-proposal-compare');
    check('Show after restores the portal',await waitUntil(()=>browser('hidden').mask));
    await clickUi('ai-proposal-apply');
    check('Apply commits a single hidden region',await waitUntil(()=>browser('hidden').committed&&!state(app).showFloorFinishes));
    await wrist();
    check('committed plan Undo is available while Ask AI is open',await waitUntil(()=>shown('undo'))&&state(app).canUndo&&state(app).workspaceOpen);
    await clickUi('undo');
    check('Undo restores the physical view and removes the region',await waitUntil(()=>!browser('hidden').committed&&!browser('hidden').mask));
  }

  if (part === 'layout') {
    browser('seed-floor');
    await send('Finish whole floor');
    const floor=browser('unnamed-floor');
    check('unnamed gapped floor previews across the hull', floor.rooms===0 && floor.preview==='lvp' && floor.vertices>0 && floor.visible && floor.uvs===floor.vertices && floor.texture32, JSON.stringify(floor));
    await clickUi('ai-proposal-apply');
    const appliedFloor=browser('unnamed-floor');
    check('Apply commits whole-floor finish and enables the layer', appliedFloor.finish==='lvp' && appliedFloor.visible);
    // Trace a floor path inside the new wall layout, then aim beyond the side wall.
    await clickUi('ai-mark');
    cli(['xr','set-transform'],{device:LEFT,position:{x:-.3,y:.9,z:-.15}});
    await aim({x:1.0,y:0,z:-.6});
    cli(['xr','set-select-value'],{device:RIGHT,value:1});await sleep(200);
    await aim({x:2.1,y:0,z:-.6});
    await aim({x:4.1,y:0,z:-.6});
    cli(['xr','set-select-value'],{device:RIGHT,value:0});await sleep(250);
    const clippedMark=browser('marks');
    check('floor trace stops at the side wall rather than crossing it',clippedMark.visible&&clippedMark.vertices>0&&clippedMark.maxX>2.8&&clippedMark.maxX<3.05,JSON.stringify(clippedMark));
    await wrist();await clickUi('ai-mark-done');await clickUi('ai-clear');
    await send('Put a table in front of me');
    check('unmarked spatial prompt uses viewer placement and yaw', browser('status').calls.at(-1).marks.length === 0 &&
      browser('status').calls.at(-1).viewer.inFrontPoint.length === 2 && Number.isFinite(browser('status').calls.at(-1).viewer.facingViewerYaw) && shown('ai-proposal-apply'));
    const originalPreview = browser('preview-fixture');
    const historyDisabled = id => inspect(workspace,'#ai-proposal-'+id)?.state.disabled;
    check('inline review buttons fit without clipping',layout(workspace,'#ai-review .action').elements.every(el=>!el.state.clipped));
    check('inline preview history starts disabled before any manual tweak',historyDisabled('undo')===true && historyDisabled('redo')===true);
    const [tableX, tableY] = browser('status').calls.at(-1).viewer.inFrontPoint.map(i => i * 0.0254);
    const table = { x: tableX, y: 0.45, z: tableY };
    await aim(table);
    const hover = spatial();
    check('fixture surface pointer and outline appear while Ask AI is open', hover.pointer?.visible && hover.hover?.visible && hover.hover.mesh);
    cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:1}]});
    await sleep(120);
    check('Grip starts immediate preview fixture drag inside Ask AI',state(app).interactionPriority==='object-drag');
    await aim({ x: tableX - 0.45, y: 0.45, z: tableY + 0.15 });
    await sleep(650);
    cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:0}]});
    await sleep(400);
    const moved = state(app).selectionInfo.split(',').map(Number);
    check('table can be selected and moved while chat remains open without Inspector', shown('ai-send') && !shown('fixture-rotate') &&
      state(app).selectedId === 'nearby-table' && Math.hypot(moved[0]*0.0254-tableX,moved[1]*0.0254-tableY)>0.12 &&
      state(app).workspaceMarkCount === 0);
    const adjustedPreview = browser('preview-fixture');
    check('dragging the table edits the unapplied preview only', originalPreview.committed===null && adjustedPreview.committed===null &&
      adjustedPreview.active && shown('ai-proposal-apply') && Math.hypot(adjustedPreview.preview.x-originalPreview.preview.x,adjustedPreview.preview.y-originalPreview.preview.y)>5);
    check('inline Undo enables after drag while Redo stays disabled',historyDisabled('undo')===false && historyDisabled('redo')===true);
    await clickUi('ai-proposal-undo');
    const undone = browser('preview-fixture');
    check('inline Undo restores only the original proposed placement without closing chat', undone.active && undone.committed===null &&
      undone.preview.x===originalPreview.preview.x && undone.preview.y===originalPreview.preview.y &&
      historyDisabled('undo')===true && historyDisabled('redo')===false && shown('ai-proposal-apply'));
    await clickUi('ai-proposal-redo');
    const redone = browser('preview-fixture');
    check('inline Redo restores the manual preview placement', redone.active && redone.committed===null &&
      redone.preview.x===adjustedPreview.preview.x && redone.preview.y===adjustedPreview.preview.y &&
      historyDisabled('undo')===false && historyDisabled('redo')===true && shown('ai-proposal-apply'));
    await clickUi('ai-proposal-apply');
    const committedPreview=browser('preview-fixture');
    check('Apply commits the manually dragged preview location', committedPreview.committed?.x===adjustedPreview.preview?.x &&
      committedPreview.committed?.y===adjustedPreview.preview?.y && !committedPreview.active);
  }

  if (part === 'camera') {
    // Set up a known table through the real proposal path, independent of the
    // manual-drag scenario. The camera assertions only need its committed pose.
    browser('seed-floor');
    await send('Put a table in front of me');
    await clickUi('ai-proposal-apply');
    const committed=browser('preview-fixture').committed;
    if (!committed) throw Error('Camera test table was not committed');
    await pinch({x:committed.x*.0254,y:.45,z:committed.y*.0254});
    check('camera test has a selected fixture',state(app).selectedId==='nearby-table');
    const moved=[committed.x,committed.y];
    check('camera opt-in keeps the Camera control disabled', !state(app).workspaceCamera && inspect(workspace, '#ai-look')?.state.disabled);
    browser('camera-enable');
    await clickUi('ai-close');
    await wrist();
    await clickUi('ask-ai');
    await clickUi('ai-look');
    await wrist();
    check('Camera opens a head-locked viewfinder, hides chat, and exposes Cancel on wrist',
      state(app).workspaceCamera && spatial().viewfinder?.visible && !shown('ai-send') && shown('ai-camera-cancel'));
    check('live uncropped camera preview has the exact shot aspect ratio',await waitUntil(()=>{const s=spatial();return s.liveCamera?.visible&&Math.abs((s.viewfinder.scale[0]*.64)/(s.viewfinder.scale[1]*.4)-168/104)<.02;}));
    await clickUi('ai-camera-cancel');
    check('Cancel returns to chat without taking a photo', await waitUntil(()=>!state(app).workspaceCamera && shown('ai-send')) && state(app).workspacePhotoCount===0);

    const selectedBefore = state(app).selectedId;
    const selectionBefore = state(app).selectionInfo;
    const takePhoto = async (button, gazeTarget) => {
      await clickUi(button);
      cli(['xr','look-at'],{device:'headset',target:gazeTarget});
      cli(['xr','set-transform'],{device:LEFT,position:{x:-.3,y:.9,z:-.1}});
      await sleep(300);
      // Head looks at a different subject from the hand. The shutter does not
      // require aiming and should never select the wall under this hand ray.
      await aim({x:1.25,y:1.1,z:-1.5});
      check('camera mode suppresses edit reticles', !spatial().pointer?.visible && !spatial().hover?.visible);
      await pinch({x:1.25,y:1.1,z:-1.5});
      if (!await waitUntil(()=>!state(app).workspaceCamera && shown('ai-send'))) throw Error('Viewfinder did not return after shutter');
    };
    const tableGaze={x:moved[0]*0.0254,y:.70,z:moved[1]*0.0254};
    await takePhoto('ai-look',tableGaze);
    check('first shutter attaches a thumbnail and preserves room selection and geometry',
      state(app).workspacePhotoCount===1 && state(app).selectedId===selectedBefore && state(app).selectionInfo===selectionBefore &&
      shown('ai-photo-remove-0') && shown('ai-photo-add') && inspect(workspace,'#ai-photos')?.state.visible && !spatial().viewfinder?.visible &&
      spatial().photoThumbnails.some(t=>t.texture && Math.abs(t.size?.[0]-84)<1 && Math.abs(t.size?.[1]-52)<1));
    await takePhoto('ai-photo-add',{x:.7,y:1.1,z:-2});
    check('second camera angle adds another thumbnail',state(app).workspacePhotoCount===2 && shown('ai-photo-remove-1'));
    browser('camera-fail-next');
    await takePhoto('ai-photo-add',{x:0,y:1.2,z:-2});
    check('failed capture returns to chat without losing existing photos',state(app).workspacePhotoCount===2 && /could not provide a camera frame/.test(status()));
    await send('Hold this request with photos');
    if (!await waitUntil(()=>browser('status').calls.at(-1)?.prompt==='Hold this request with photos')) throw Error('Photo request never reached provider');
    const photoCall=browser('status').calls.at(-1);
    check('in-flight photo request immediately clears the composer tray',state(app).workspacePhotoCount===0&&!shown('ai-photo-remove-0')&&inspect(workspace,'#ai-photos')?.state.displayed===false&&spatial().photoThumbnails.length===0);
    check('live request includes two distinct JPEGs and matching head-gaze metric contexts',
      photoCall.images.length===2 && photoCall.images[0]!==photoCall.images[1] && photoCall.images.every(i=>i.startsWith('data:image/jpeg;base64,')) &&
      photoCall.photos.length===2 && photoCall.photos.every((p,i)=>p.index===i && p.cameraPosition.length===3 && p.lookDirection.length===2) &&
      Math.hypot(photoCall.photos[0].lookDirection[0]-photoCall.photos[1].lookDirection[0],photoCall.photos[0].lookDirection[1]-photoCall.photos[1].lookDirection[1])>.1,
      JSON.stringify(photoCall.photos));
    await clickUi('ai-stop');
    check('Stop preserves both attached photos', state(app).workspacePhotoCount===2 && shown('ai-photo-remove-1'));
    await clickUi('ai-photo-remove-0');
    check('removing the first thumbnail preserves the second', state(app).workspacePhotoCount===1 && !shown('ai-photo-remove-1') && shown('ai-photo-remove-0'));
    await send('Describe attached photo');
    check('provider failure exposes Retry and keeps the original draft and photo', await waitUntil(()=>shown('ai-retry')) &&
      state(app).workspacePhotoCount===1 && browser('status').transcript==='Describe attached photo' &&
      !shown('ai-send') && status()?.includes('temporarily unavailable'));
    await clickUi('ai-retry');
    check('successful send transmits just the remaining JPEG with its original grounding and clears thumbnails',
      await waitUntil(()=>state(app).workspacePhotoCount===0 && !shown('ai-photo-add')) &&
      browser('status').calls.at(-1).images[0]===photoCall.images[1] &&
      JSON.stringify(browser('status').calls.at(-1).photos[0])===JSON.stringify({...photoCall.photos[1],index:0}) &&
      !inspect(workspace,'#ai-photos')?.state.visible && spatial().photoThumbnails.length===0);
    const retried = browser('status').calls.filter(call=>call.prompt==='Describe attached photo');
    check('Retry sends the same JPEG and prompt without a duplicate message or lost attachment', retried.length===3 &&
      retried.every(call=>call.images[0]===retried[0].images[0]) && users().filter(u=>u.text==='Describe attached photo').length===1 &&
      layout(workspace,'.chat-photo-badge').elements.some(el=>el.text==='1 photo') && !shown('ai-retry'));
    browser('attach-files');
    check('uploaded files and images share the attachment tray',await waitUntil(()=>shown('ai-file-remove-1')&&shown('ai-photo-remove-0')));
    await clickUi('ai-file-remove-0');
    check('file removal preserves the remaining file',await waitUntil(()=>!shown('ai-file-remove-1')&&inspect(workspace,'#ai-file-label-0')?.text.includes('takeoff.csv')));
    await clickUi('ai-photo-remove-0');
    check('uploaded image can be removed independently',state(app).workspacePhotoCount===0&&shown('ai-file-remove-0'));
    await send('Hold this request with files');
    check('in-flight file request hides the composer tray',await waitUntil(()=>browser('status').calls.at(-1)?.prompt==='Hold this request with files'&&!shown('ai-file-remove-0')&&!inspect(workspace,'#ai-photos')?.state.visible)&&browser('status').calls.at(-1).files[0].name==='takeoff.csv');
    await clickUi('ai-stop');
    check('Stop restores the exact file pill',await waitUntil(()=>shown('ai-file-remove-0')&&inspect(workspace,'#ai-file-label-0')?.text.includes('takeoff.csv')));
    await send('Read the attached takeoff');
    check('CSV reaches the provider, table renders, and file strip clears',await waitUntil(()=>!shown('ai-file-remove-0')&&layout(workspace,'.chat-markdown-table').elements.length>0)&&browser('status').calls.at(-1).files[0].name==='takeoff.csv');
    cli(['xr','look-at'],{device:'headset',target:{x:0,y:1.5,z:-2}});
    await wrist();
    await sleep(300);
    if (!hands) {
      await clickUi('ai-follow');
      await clickUi('ai-transcript');
      check('keyboard is visible before moving the AI panel',shown('key-q'));
      const pose = await gripPanel(workspace, 'ai-close', true);
      check('grip moves the workspace and release preserves its position and orientation', pose.nativeGrabbed && pose.movement > 0.12 && pose.releasedMovement < 0.025 && pose.releasedRotation < 0.02 && pose.depthMovement > 0.1 && pose.pullMovement > 0.06 && pose.upright && pose.facing > .995 && pose.reach >= .45 && pose.reach <= 2.5,
        JSON.stringify(pose));
      check('manual grip disables Follow', !hasFollower() && followLabel() === 'Follow off');
      check('moving the AI panel hides the keyboard rather than orphaning it',!shown('key-q')&&shown('ai-transcript'));
    }
    await clickUi('ai-follow');
    await clickUi('ai-close');
    check('closing Ask AI removes Follow', !hasFollower());
  }

  const errors = errorsSinceReload();
  check('no app console errors through the live flow', errors.length === 0, errors.join(' | '));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
    browser('restore');
  } catch (error) {
    console.error('Could not restore the emulator after the AI scenario', error);
    process.exitCode = 1;
  }
}
process.exit(failed() || process.exitCode ? 1 : 0);
}).result.entities[0].entityIndex;
    check('assistant spawns one native spatial panel with color options',await waitUntil(()=>shown('spatial-swatch-1')&&shown('spatial-surface-dismiss')));
    check('spatial reply tucks the expanded chat into the command pill',await waitUntil(()=>shown('ai-pill-expand')&&!shown('ai-send')));
    const initialCalls=browser('status').calls.length;
    const before=browser('surface-state',id);
    await clickUi('spatial-swatch-1');
    check('first swatch opens local preview without a network call',await waitUntil(()=>browser('surface-state',id).previewColor==='#718477')&&browser('status').calls.length===initialCalls);
    await clickUi('spatial-swatch-2');
    check('second swatch updates only preview',await waitUntil(()=>browser('surface-state',id).previewColor==='#223366')&&browser('surface-state',id).committedColor===before.committedColor&&browser('status').calls.length===initialCalls);
    await clickUi('spatial-surface-dismiss');
    check('dismiss removes the native input targets',await waitUntil(()=>!shown('spatial-swatch-1')));
    await clickUi('ai-pill-expand');
    check('expanded chat restores transcript and composer',await waitUntil(()=>shown('ai-send')&&!shown('ai-pill-expand')));
    const reopen=targets().find(t=>t.name.startsWith('ai-surface-reopen-'));
    if(!reopen)throw Error('Missing chat recall card');
    await clickUi(reopen.name);
    check('chat card recalls the widget without sending a request',await waitUntil(()=>shown('spatial-swatch-2'))&&browser('status').calls.length===initialCalls);
    await clickUi('spatial-apply-6');
    check('explicit Apply commits the selected color',await waitUntil(()=>browser('surface-state',id).committedColor==='#223366'&&!browser('surface-state',id).active));
    await clickUi('spatial-choice-4');
    check('agent choice sends one prompt and replaces the existing panel',await waitUntil(()=>browser('status').calls.at(-1)?.prompt==='Pick a favorite paint color'&&inspect(panel,'#spatial-surface-title')?.text==='Recommended color'&&!shown('spatial-swatch-1')));
    await clickUi('spatial-surface-dismiss');
    await clickUi('ai-pill-done');
    check('selected wall exposes contextual AI chips',await waitUntil(()=>shown('insp-ai-chip-0')&&shown('insp-speak')));
    await clickUi('insp-ai-chip-0');
    check('Inspector opens compact workspace with focused wall context and anchored swatches',await waitUntil(()=>shown('ai-pill-expand')&&shown('spatial-swatch-1'))&&browser('status').calls.at(-1)?.selected==='wall'&&browser('status').calls.at(-1)?.prompt.startsWith('Suggest 5 paint colors'));
    await clickUi('spatial-swatch-1');
    await clickUi('spatial-swatch-2');
    await clickUi('spatial-surface-dismiss');
    await clickUi('ai-pill-expand');
    check('edited review exposes a refine action',await waitUntil(()=>shown('ai-refine')));
    await clickUi('ai-refine');
    check('refinement carries the manually adjusted preview',await waitUntil(()=>browser('status').calls.at(-1)?.prompt.startsWith('Refine around my edits'))&&browser('status').calls.at(-1)?.adjustedPreview===true);
  }
  if (part === 'walk-talk') {
    browser('camera-enable');
    await send('Look at this wall');
    await wrist();
    check('AI camera action opens the viewfinder and exposes cancel', await waitUntil(() =>
      state(app).activeToolMode === 'workspace-camera' && shown('ai-camera-cancel')));
    await clickUi('ai-camera-cancel');
    check('Cancelling the AI-opened camera returns to chat', await waitUntil(() => !state(app).workspaceCamera && shown('ai-send')));
    await clickUi('ai-walk-talk');
    await wrist();
    check('Walk & Talk offers Camera and Mark', await waitUntil(() => shown('walk-camera') && shown('walk-mark')));
    await clickUi('walk-camera');
    check('Wrist Camera opens the shared viewfinder', await waitUntil(() =>
      state(app).activeToolMode === 'workspace-camera' && shown('ai-camera-cancel') && !shown('walk-mark')));
    cli(['xr', 'set-transform'], { device: LEFT, position: { x: -.3, y: .9, z: -.1 } });
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    check('Shutter attaches a photo and returns to Walk & Talk', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspacePhotoCount === 1 && shown('walk-camera') && !shown('ai-send')));
    await clickUi('walk-mark');
    check('Wrist Mark enters surface marking', await waitUntil(() => state(app).activeToolMode === 'workspace-mark'));
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    await clickUi('ai-mark-done');
    check('Done marking returns to Walk & Talk with a saved mark', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspaceMarkCount === 1 && shown('walk-mark') && !shown('ai-send')));
    check('Walk & Talk still allows selection and offers Clear marks', state(app).activeToolMode === 'select' && shown('walk-clear-marks'));
    await clickUi('walk-clear-marks');
    check('Clear marks removes the saved mark without opening chat', await waitUntil(() =>
      state(app).workspaceWalkTalk && state(app).workspaceMarkCount === 0 && !shown('walk-clear-marks')));
    await clickUi('walk-mark');
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    await wrist();
    await clickUi('ai-mark-done');
    await clickUi('walk-open-chat');
    await send('Make this wall 106 inches');
    check('Voice replies send spoken guidance with the photo and mark', await waitUntil(() => {
      const call = browser('status').calls.at(-1);
      return call?.prompt === 'Make this wall 106 inches' && call.spoken && call.images.length === 1 && call.marks.length === 1;
    }));
    await clickUi('ai-walk-talk');
    await wrist();
    await clickUi('proposal-apply');
    check('Wrist Apply clears the saved mark and keeps Walk & Talk active', await waitUntil(() =>
      state(app).workspaceMarkCount === 0 && state(app).workspaceWalkTalk && state(app).message.startsWith('Proposal applied')) && !browser('marks').visible);
  }

  if (part === 'conversation') {
    check('Follow is off by default', !hasFollower() && followLabel() === 'Follow off');
    await clickUi('ai-follow');
    check('Follow attaches PivotY and updates the label', hasFollower() && followLabel() === 'Follow on' &&
      cli(['ecs','query'],{entityIndex:workspace}).result.components.find(c=>c.componentId==='Follower')?.values.behavior === 'pivot-y');
    await clickUi('ai-follow');
    check('Follow off removes the native follower', !hasFollower() && followLabel() === 'Follow off');
    const panel = layout(workspace, '#ai-body').panel.computedSize;
    const body = inspect(workspace, '#ai-body');
    const thread = inspect(workspace, '#ai-thread');
    check('the native body and thread occupy the panel width', panel.width === 920 &&
      Math.abs(body.layout.size[0] - panel.width) < 3 && thread.layout.size[0] >= panel.width - 34, JSON.stringify({ panel, body: body.layout.size, thread: thread.layout.size }));
    await clickUi('ai-size-toggle');
    check('compact mode fits 700 px', await waitUntil(()=>layout(workspace,'#ai-body').panel.computedSize?.width===700));
    await clickUi('ai-size-toggle');
    check('wide mode restores 920 px', await waitUntil(()=>layout(workspace,'#ai-body').panel.computedSize?.width===920));
    const emptyHeight = cardHeight();
    await aim(targets().find(({ name }) => name === 'ai-transcript').position);
    check('aiming at Ask AI takes priority over the room pointer', state(app).hoveredPanel === 'workspace' && !state(app).roomPointerActive);

    check('live mode hides Preview demo and the empty New chat control', !shown('ai-demo') && !shown('ai-new-chat'));
    check('live chat exposes Speak and voice reply controls', shown('ai-speak') && shown('ai-voice'));
    const initialVoice=browser('status').voiceReplies;
    await clickUi('ai-voice');
    check('voice reply toggle persists to this browser', browser('status').voiceReplies === !initialVoice);
    if (browser('status').voiceReplies) await clickUi('ai-voice');
    await pinch({ x: 0.6, y: 1.2, z: -1.02 });
    check('neutral select while chat is open creates no marks', state(app).workspaceMarkCount === 0 && state(app).selectedKind === 'wall');
    await clickUi('ai-mark');
    await wrist();
    check('Mark surface hides the central chat and shows the return control', state(app).workspaceMarking && shown('ai-mark-done') && !shown('ai-transcript'));
    cli(['xr', 'set-transform'], { device: LEFT, position: { x: -0.3, y: 0.9, z: -0.1 } });
    await sleep(300);
    await aim({ x: -0.52, y: 1.25, z: -1.02 });
    check('Mark surface provides a visible ring before selecting', spatial().reticle?.visible === true);
    await pinch({ x: -0.52, y: 1.25, z: -1.02 });
    await aim({ x: -0.92, y: 1.0, z: -1.02 });
    cli(['xr', 'set-select-value'], { device: RIGHT, value: 1 });
    await sleep(300);
    await aim({ x: -0.55, y: 1.0, z: -1.02 });
    await aim({ x: -0.65, y: 1.25, z: -1.02 });
    cli(['xr', 'set-select-value'], { device: RIGHT, value: 0 });
    await sleep(300);
    const markStatus = browser('marks');
    check('point and drag create two visible spatial marks while the chat is hidden', state(app).workspaceMarkCount === 2 && markStatus.visible && markStatus.vertices > 0, JSON.stringify(markStatus));
    await wrist();
    await clickUi('ai-mark-done');
    check('Done marking restores chat and retains the marks', !state(app).workspaceMarking && shown('ai-transcript') && state(app).workspaceMarkCount === 2);
    await send('Make this wall 106 inches');

    let { calls, transcript } = browser('status');
    check('live Send forwards the text, selected wall, point and area trace in JSON mode',
      calls.length === 1 && calls[0].prompt === 'Make this wall 106 inches'
        && calls[0].model === 'mock-vision' && calls[0].authenticated && calls[0].jsonMode
        && calls[0].stream && calls[0].viewer?.position.length===3 && calls[0].selected === 'wall' && calls[0].height === 96 && calls[0].marks.join() === 'point,area');
    check('after preview shows spatial delta badges',browser('presence').diff);
    check('Send shows the reply, clears the input and opens proposal review',
      replies().some((reply) => reply.text === 'I suggest 106 inches.') && transcript === '' && shown('ai-proposal-apply') && shown('ai-new-chat'));
    await clickUi('ai-walk-talk');
    await wrist();
    check('Walk & Talk hides chat, enables voice and exposes wrist review',state(app).workspaceWalkTalk&&!shown('ai-send')&&shown('walk-mic')&&shown('walk-open-chat')&&shown('proposal-apply')&&shown('proposal-discard')&&browser('status').voiceReplies);
    await clickUi('walk-open-chat');
    check('Open chat restores composer and review',!state(app).workspaceWalkTalk&&shown('ai-send')&&shown('ai-proposal-apply'));
    if(browser('status').voiceReplies)await clickUi('ai-voice');
    const headerActions=['ai-walk-talk','ai-follow','ai-voice','ai-size-toggle','ai-new-chat','ai-close'].map(id=>inspect(workspace,'#'+id));
    check('Ask AI action row fits without wrapping or clipping',headerActions.every(el=>el?.state.visible&&!el.state.clipped&&Math.abs(el.layout.relativeCenter[1]-headerActions[0].layout.relativeCenter[1])<2)&&!inspect(workspace,'#ai-title').state.clipped);
    await clickUi('ai-size-toggle');
    check('compact header actions remain within the panel',await waitUntil(()=>['ai-walk-talk','ai-follow','ai-voice','ai-size-toggle','ai-new-chat','ai-close'].every(id=>!inspect(workspace,'#'+id)?.state.clipped)));
    await clickUi('ai-size-toggle');
    const userBubble = inspect(workspace, '.chat-user-bubble');
    check('user messages align right and the assistant wraps without horizontal clipping', userBubble.layout.relativeCenter[0] > 0 &&
      replies()[0]?.state.clipped === false, JSON.stringify(userBubble.layout));
    const clear = inspect(workspace, '#ai-clear');
    const camera = inspect(workspace, '#ai-look');
    check('Clear mark and Camera remain on a single unclipped toolbar row', !clear.state.clipped && !camera.state.clipped &&
      Math.abs(clear.layout.size[1] - camera.layout.size[1]) < 2 && Math.abs(clear.layout.relativeCenter[1] - camera.layout.relativeCenter[1]) < 2);
    check('the request appears above the first response', inspect(workspace, '.chat-user-copy')?.text === 'Make this wall 106 inches');

    await clickUi('ai-edit-message-1');
    const recalled = browser('status');
    check('tapping the sent user message reopens the keyboard with the original prompt', recalled.focused && recalled.transcript === 'Make this wall 106 inches');
    browser('type', '');
    await clickUi('ai-close');
    check('the dock keeps the proposal summary after Close', summary() === 'Set wall to 106 inches', summary());
    await clickUi('proposal-revise');
    await clickUi('ai-mark');
    await wrist();
    await pinch({ x: 0.55, y: 1.4, z: -1.02 });
    check('marking remains available with an active proposal', state(app).workspaceMarkCount === 3);
    await wrist();
    await clickUi('ai-mark-done');
    await send('Make it 110 inches instead');
    ({ calls } = browser('status'));
    check('Revise sends conversation history and the active preview against the unchanged base wall',
      calls.length === 2 && calls[1].priorSummary === 'Set wall to 106 inches' && calls[1].height === 96
        && calls[1].history[0]?.content === 'Make this wall 106 inches'
        && calls[1].history[1]?.content === 'I suggest 106 inches.');
    check('the revised preview replaces the first one', replies().some((reply) => reply.text === 'I suggest 110 inches.'));
    await clickUi('ai-proposal-apply');
    check('Apply commits the revision as an undoable change', /^Proposal applied/.test(state(app).message) && state(app).canUndo);

    check('applying proposal hides spatial delta badges',!browser('presence').diff);
    check('inline Apply keeps the chat available', shown('ai-new-chat') && !shown('ai-proposal-apply'));
    await clickUi('ai-new-chat');
    check('New chat asks before clearing', shown('ai-new-chat') && replies().length > 0);
    await clickUi('ai-new-chat');
    check('Confirming New chat clears the thread', !shown('ai-new-chat') && replies().length === 0);
    await send('How tall is the wall now?');
    ({ calls, transcript } = browser('status'));
    check('a fresh question reads the committed height and produces only a reply',
      calls.length === 3 && calls[2].height === 110 && calls[2].history.length === 0 && !calls[2].priorSummary
        && transcript === '' && replies()[0]?.text === 'The wall is 110 inches tall.' && !shown('proposal-apply'));
    const tail = () => replies().find((reply) => reply.text === 'End of the layout notes.');
    await waitUntil(()=>!!tail());
    check('the fixed conversation area keeps the composer visible for an unusually long reply',
      layout(workspace, '#ai-thread').panel.computedSize?.width === 920 &&
        cardHeight() === emptyHeight && shown('ai-send')
        && replies()[1]?.text.startsWith('Detail 1') && tail()?.state.clipped, JSON.stringify({width:layout(workspace,'#ai-thread').panel.computedSize?.width,emptyHeight,height:cardHeight(),send:shown('ai-send'),detail:replies()[1]?.text?.slice(0,30),clipped:tail()?.state.clipped}));
    if (!hands) {
      const heading = () => replies().find((reply) => reply.text === 'The wall is 110 inches tall.');
      await aim(targets().find(({ name }) => name === 'ai-later').position);
      cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 1 }] });
      await sleep(650);
      cli(['xr', 'set-gamepad-state'], { device: RIGHT, axes: [{ index: 1, value: 0 }] });
      check('thumbstick Y scrolls the hovered chat', heading()?.state.clipped === true);
    }
    for (let i = 0; i < 8 && tail()?.state.clipped && !inspect(workspace, '#ai-later').state.disabled; i++) await clickUi('ai-later');
    check('Later reveals the end of a long answer', tail()?.state.visible === true);
    await clickUi('ai-earlier');
    check('Earlier scrolls back through the answer', inspect(workspace, '#ai-later').state.disabled === false);

    await send('Summarize that in a few points.');
    check('the short structured reply is visible when it arrives', await waitUntil(()=>{const title=replies().find(r=>r.text==='Wall summary'),end=replies().find(r=>r.text==='End of the summary.');return title?.state.visible&&!title.state.clipped&&end?.state.visible&&!end.state.clipped;}));
  }

  if (part === 'reasoning') {
    await send('Hold this request until Stop');
    check('the pending request leaves no duplicate draft in the composer', inspect(workspace, '#ai-transcript-label')?.text === 'Waiting for reply...' && browser('status').transcript === '');
    check('a pending request shows Thinking and a Stop control without Send or Speak', status()?.startsWith('Thinking...') && shown('ai-stop') && !shown('ai-send') && !shown('ai-speak'), status());
    check('pending request shows an in-world anchor',browser('presence').thinking);
    check('streaming thought shows a status dot before any reasoning tokens',layout(workspace,'.chat-thought-dot').elements.at(-1)?.state.visible===true);
    await clickUi('ai-stop');
    check('thinking beacon fades out on Stop',await waitUntil(()=>!browser('presence').thinking,2500));
    check('Stop aborts the fetch and leaves the draft available', browser('status').calls.find((call) => call.prompt === 'Hold this request until Stop')?.canceled === true
      && browser('status').transcript === 'Hold this request until Stop' && shown('ai-send'));

    const stopped = 'Hold this request until Stop';
    check('Stop removes the aborted bubble', !users().some((entry) => entry.text === stopped));
    await send(stopped);
    check('resending the restored draft adds exactly one user bubble and receives a reply',
      await waitUntil(()=>users().filter((entry) => entry.text === stopped).length === 1 && replies().some((entry) => entry.text === 'Ready to continue.')));

    await send('Stream a thought');
    const thought = () => layout(workspace, '.chat-thought-copy').elements.at(-1);
    const thoughtLabel = () => layout(workspace, '.chat-thought-label').elements.at(-1);
    const thoughtToggle = () => layout(workspace, '.chat-thought-toggle-label').elements.at(-1);
    check('provider reasoning streams inside the assistant turn', await waitUntil(()=>thought()?.text?.includes('Checking doorway clearance') && thought()?.state.visible));
    browser('finish-reasoning');
    check('inline thought collapses when the streamed reply arrives', await waitUntil(() => thoughtLabel()?.text.startsWith('Thought for') && thoughtLabel()?.text.includes('steps') && !thought()?.state.visible && replies().some(r=>r.text==='The clearance looks good in the recorded plan.')));
    check('spatial reply highlights the relevant wall',browser('presence').focus);
    // Finalizing a streamed thought collapses its box and schedules a scroll
    // after Yoga layout. Wait for that position before sampling XR targets.
    await sleep(450);
    const pill = layout(workspace, '.chat-thought-pill').elements.at(-1);
    const targetBefore = targets().find(t=>t.name===pill.id);
    await clickUi(pill.id);
    check('completed thought expands on click', await waitUntil(() => thoughtToggle()?.text === 'Hide' && layout(workspace,'.chat-thought-step-copy').elements.some(e=>e.text?.includes('Checking doorway clearance')), 2500),
      JSON.stringify({ pill: layout(workspace, '#' + pill.id).elements[0], targetBefore, label: thoughtLabel(), thought: thought() }));
    const step=layout(workspace,'.chat-thought-step').elements.find(e=>e.state.visible&&!e.state.clipped);
    check('individual reasoning step is available',!!step);
    if(step){await clickUi(step.id);check('individual reasoning details expand',layout(workspace,'.chat-thought-step-copy').elements.some(e=>e.state.visible));}
    await sleep(450);
    await clickUi(pill.id);
    check('completed thought collapses again on click', await waitUntil(() => thoughtToggle()?.text === 'Show' && !thought()?.state.visible, 2500));
    await sleep(450);
    const messages = inspect(workspace, '#ai-messages');
    const finalBubble = layout(workspace, '.chat-assistant-bubble').elements.at(-1);
    // The bubble's relativeCenter is relative to its messages container.
    const clearance = finalBubble.layout.relativeCenter[1] + (messages.layout.size[1] - finalBubble.layout.size[1]) / 2;
    const padding = Number.parseFloat(spatial().messagesPadding);
    check('last message has generous bottom clearance', padding >= 32 && clearance >= 32 && !finalBubble.state.clipped,
      JSON.stringify({ padding, clearance, messages: messages.layout, bubble: finalBubble.layout }));

    await send('Make this wall 106 inches');
    await clickUi('ai-proposal-discard');
    check('inline Discard clears the review while keeping chat open', !shown('ai-proposal-apply') && shown('ai-send') && /discarded/i.test(status() ?? ''));
    await send('Hold this request until Close');
    await clickUi('ai-close');
    check('closing chat keeps the request active and exposes wrist progress', await waitUntil(()=>shown('ai-background-stop')) &&
      !browser('status').calls.find(call=>call.prompt==='Hold this request until Close')?.canceled);
    await clickUi('ask-ai');
    check('reopening chat returns to the same pending turn', await waitUntil(()=>shown('ai-stop')));
    await clickUi('ai-stop');
    check('explicit Stop cancels the same request after reopening', browser('status').calls.find((call) => call.prompt === 'Hold this request until Close')?.canceled === true);
    await send('Hold this request until XR ends');
    cli(['xr', 'exit'], {});
    await sleep(300);
    check('leaving XR preserves the pending fetch', !browser('status').calls.find((call) => call.prompt === 'Hold this request until XR ends')?.canceled);

    await enterXR();
    await wrist();
    setState(app, 'startOverRequested', true);
    await sleep(450);
    await clickUi('ask-ai');
    check('confirmed Start over clears chat and cancels its pending turn', !shown('ai-new-chat') && browser('status').transcript === '' &&
      browser('status').calls.find(call => call.prompt === 'Hold this request until XR ends')?.canceled === true);
    await clickUi('ai-start-takeoff');
    check('quick starter immediately sends its own prompt', browser('status').calls.some((call) => call.prompt === 'Material takeoff'));
    if (!await waitUntil(() => shown('ai-send'))) throw Error('Quick starter did not complete before the floor edit.');
  }

  if (part === 'artifacts') {
    const phaseTwo = 'Add a chair and finish the studio';
    await send(phaseTwo);
    await sleep(1500);
    const after = browser('phase-two');
    check('Script furniture renders solid and previews the ceiling without committing the fixture or model',
      after.modelParts === 1 && after.solid && after.ceilingVertices > 0 && !after.activeHasFixture && !after.activeHasModel && shown('ai-proposal-save-variant'), JSON.stringify(after));
    const chair = cli(['ecs','find'],{namePattern:'^FixtureModel:phase-two-chair$'}).result.entities[0];
    const chairComponents = chair && cli(['ecs','query'],{entityIndex:chair.entityIndex}).result.components;
    check('modeled floor furniture carries soft depth and a native contact shadow',
      chairComponents?.some(c=>c.componentId==='ContactShadow' && Math.abs(c.values.opacity-.55)<.001) &&
      chairComponents?.some(c=>c.componentId==='DepthOccludable' && c.values.mode==='MinMaxSoftOcclusion') && after.contactShadow);
    await clickUi('ai-proposal-compare');
    check('active artifact lets the bottom bar own proposal actions',
      layout(workspace, '.chat-artifact-preview').elements.at(-1)?.state.displayed === false &&
      !targets().some(({ name }) => /^ai-artifact-(apply|compare|discard)-/.test(name)) &&
      shown('ai-proposal-apply') && shown('ai-proposal-compare') && shown('ai-proposal-discard'));
    const before = browser('phase-two');
    check('Show before restores the committed model and ceiling', before.modelParts === 0 && before.ceilingVertices === 0);
    await clickUi('ai-proposal-compare');
    check('Show after restores the same preview', browser('phase-two').modelParts === 1);
    await clickUi('ai-proposal-compare');
    await clickUi('ai-proposal-save-variant');
    const savedVariant = browser('phase-two');
    check('Save variant stores After even while showing Before, and refreshes the Companion picker',
      savedVariant.active === 'original' && !savedVariant.activeHasFixture && !savedVariant.activeHasModel &&
        savedVariant.savedFixture?.assetId === 'phase-two-oak-chair' && savedVariant.savedRoom?.ceilingType === 'drop' &&
        savedVariant.pickerRefreshed && /^Saved as variant/.test(state(app).message) && !shown('proposal-apply'), JSON.stringify(savedVariant));

    const artifact=layout(workspace,'.chat-artifact').elements.at(-1);
    check('saved proposal has a chat artifact card',!!artifact);
    const previewButton=layout(workspace,'.chat-artifact-preview').elements.at(-1);
    // Earlier card may extend below the viewport: scroll to its controls.
    check('artifact offers Preview in room',!!previewButton);
    if(previewButton){
      for(let i=0;i<4&&!shown(previewButton.id);i++)await clickUi('ai-later');
      await clickUi(previewButton.id);
      check('saved artifact reopens its proposal',await waitUntil(()=>shown('ai-proposal-apply')));
      await clickUi('ai-proposal-discard');
    }
  }

  if (part === 'materials') {
    browser('attach-files');
    check('reference image attached for material matching',await waitUntil(()=>state(app).workspacePhotoCount===1));
    await send('Match the oak sample to the wall and room floor');
    check('AI custom material previews as PBR on both wall and room floor',await waitUntil(()=>{const m=browser('materials');return m.wallRendered&&m.floorRendered&&m.room&&!m.committed;}));
    check('material artifact includes a human-readable material chip',layout(workspace,'.chat-artifact-chip').elements.some(e=>e.text==='Warm White Oak') && browser('status').calls.at(-1).images.length===1);
    await clickUi('ai-proposal-compare');
    check('Show before removes the custom material preview',await waitUntil(()=>!browser('materials').defined&&!browser('materials').wallRendered));
    await clickUi('ai-proposal-compare');
    check('Show after restores the custom finish',await waitUntil(()=>browser('materials').wallRendered&&browser('materials').floorRendered));
    await clickUi('ai-proposal-apply');
    check('Apply commits the reusable material and both references',await waitUntil(()=>{const m=browser('materials');return m.committed&&m.wall&&m.room;}));
  }

  if(part==='colors'){
    browser('seed-color-cutout');
    setState(app,'showRealWalls',false);setState(app,'showPlanWalls',false);
    await send('Paint the wall navy and the cutout magenta');
    check('Workspace preview shows opaque navy paint and magenta trim with no cutout wireframe',await waitUntil(()=>{const c=browser('wall-colors');return c.wallOpaque&&c.realOpaque&&!c.cutoutVisible&&c.trimMagenta&&state(app).tool==='workspace';}));
    await clickUi('ai-proposal-compare');
    check('Before hides proposed wall and cutout colors',await waitUntil(()=>{const c=browser('wall-colors');return !c.wallOpaque&&!c.cutoutVisible&&!c.trimMagenta;}));
    await clickUi('ai-proposal-compare');
    await clickUi('ai-proposal-apply');
    check('Apply makes both affected wall layers visible',await waitUntil(()=>state(app).showRealWalls&&state(app).showPlanWalls&&browser('wall-colors').trimMagenta));
  }

  if(part==='hidden'){
    browser('seed-hidden-finish');
    setState(app, 'showFloorFinishes', false);
    await send('Hide the coffee table in this corner');
    check('no-scan hide previews a planned-finish portal without an unselected wireframe',await waitUntil(()=>{const h=browser('hidden');return h.region&&h.mask&&!h.border&&h.planes&&!h.committed&&!state(app).showFloorFinishes;}));
    check('hide reply reports the no-scan protection and material-free capture context',status()?.includes('No scan loaded')&&browser('status').calls.at(-1).hasCapture===false&&layout(workspace,'.chat-artifact-chip').elements.some(e=>e.text==='Hide: Coffee table'));
    await clickUi('ai-proposal-compare');
    check('Show before restores the physical view',await waitUntil(()=>!browser('hidden').mask&&!browser('hidden').region));
    await clickUi('ai-proposal-compare');
    check('Show after restores the portal',await waitUntil(()=>browser('hidden').mask));
    await clickUi('ai-proposal-apply');
    check('Apply commits a single hidden region',await waitUntil(()=>browser('hidden').committed&&!state(app).showFloorFinishes));
    await wrist();
    check('committed plan Undo is available while Ask AI is open',await waitUntil(()=>shown('undo'))&&state(app).canUndo&&state(app).workspaceOpen);
    await clickUi('undo');
    check('Undo restores the physical view and removes the region',await waitUntil(()=>!browser('hidden').committed&&!browser('hidden').mask));
  }

  if (part === 'layout') {
    browser('seed-floor');
    await send('Finish whole floor');
    const floor=browser('unnamed-floor');
    check('unnamed gapped floor previews across the hull', floor.rooms===0 && floor.preview==='lvp' && floor.vertices>0 && floor.visible && floor.uvs===floor.vertices && floor.texture32, JSON.stringify(floor));
    await clickUi('ai-proposal-apply');
    const appliedFloor=browser('unnamed-floor');
    check('Apply commits whole-floor finish and enables the layer', appliedFloor.finish==='lvp' && appliedFloor.visible);
    // Trace a floor path inside the new wall layout, then aim beyond the side wall.
    await clickUi('ai-mark');
    cli(['xr','set-transform'],{device:LEFT,position:{x:-.3,y:.9,z:-.15}});
    await aim({x:1.0,y:0,z:-.6});
    cli(['xr','set-select-value'],{device:RIGHT,value:1});await sleep(200);
    await aim({x:2.1,y:0,z:-.6});
    await aim({x:4.1,y:0,z:-.6});
    cli(['xr','set-select-value'],{device:RIGHT,value:0});await sleep(250);
    const clippedMark=browser('marks');
    check('floor trace stops at the side wall rather than crossing it',clippedMark.visible&&clippedMark.vertices>0&&clippedMark.maxX>2.8&&clippedMark.maxX<3.05,JSON.stringify(clippedMark));
    await wrist();await clickUi('ai-mark-done');await clickUi('ai-clear');
    await send('Put a table in front of me');
    check('unmarked spatial prompt uses viewer placement and yaw', browser('status').calls.at(-1).marks.length === 0 &&
      browser('status').calls.at(-1).viewer.inFrontPoint.length === 2 && Number.isFinite(browser('status').calls.at(-1).viewer.facingViewerYaw) && shown('ai-proposal-apply'));
    const originalPreview = browser('preview-fixture');
    const historyDisabled = id => inspect(workspace,'#ai-proposal-'+id)?.state.disabled;
    check('inline review buttons fit without clipping',layout(workspace,'#ai-review .action').elements.every(el=>!el.state.clipped));
    check('inline preview history starts disabled before any manual tweak',historyDisabled('undo')===true && historyDisabled('redo')===true);
    const [tableX, tableY] = browser('status').calls.at(-1).viewer.inFrontPoint.map(i => i * 0.0254);
    const table = { x: tableX, y: 0.45, z: tableY };
    await aim(table);
    const hover = spatial();
    check('fixture surface pointer and outline appear while Ask AI is open', hover.pointer?.visible && hover.hover?.visible && hover.hover.mesh);
    cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:1}]});
    await sleep(120);
    check('Grip starts immediate preview fixture drag inside Ask AI',state(app).interactionPriority==='object-drag');
    await aim({ x: tableX - 0.45, y: 0.45, z: tableY + 0.15 });
    await sleep(650);
    cli(['xr','set-gamepad-state'],{device:RIGHT,buttons:[{index:1,value:0}]});
    await sleep(400);
    const moved = state(app).selectionInfo.split(',').map(Number);
    check('table can be selected and moved while chat remains open without Inspector', shown('ai-send') && !shown('fixture-rotate') &&
      state(app).selectedId === 'nearby-table' && Math.hypot(moved[0]*0.0254-tableX,moved[1]*0.0254-tableY)>0.12 &&
      state(app).workspaceMarkCount === 0);
    const adjustedPreview = browser('preview-fixture');
    check('dragging the table edits the unapplied preview only', originalPreview.committed===null && adjustedPreview.committed===null &&
      adjustedPreview.active && shown('ai-proposal-apply') && Math.hypot(adjustedPreview.preview.x-originalPreview.preview.x,adjustedPreview.preview.y-originalPreview.preview.y)>5);
    check('inline Undo enables after drag while Redo stays disabled',historyDisabled('undo')===false && historyDisabled('redo')===true);
    await clickUi('ai-proposal-undo');
    const undone = browser('preview-fixture');
    check('inline Undo restores only the original proposed placement without closing chat', undone.active && undone.committed===null &&
      undone.preview.x===originalPreview.preview.x && undone.preview.y===originalPreview.preview.y &&
      historyDisabled('undo')===true && historyDisabled('redo')===false && shown('ai-proposal-apply'));
    await clickUi('ai-proposal-redo');
    const redone = browser('preview-fixture');
    check('inline Redo restores the manual preview placement', redone.active && redone.committed===null &&
      redone.preview.x===adjustedPreview.preview.x && redone.preview.y===adjustedPreview.preview.y &&
      historyDisabled('undo')===false && historyDisabled('redo')===true && shown('ai-proposal-apply'));
    await clickUi('ai-proposal-apply');
    const committedPreview=browser('preview-fixture');
    check('Apply commits the manually dragged preview location', committedPreview.committed?.x===adjustedPreview.preview?.x &&
      committedPreview.committed?.y===adjustedPreview.preview?.y && !committedPreview.active);
  }

  if (part === 'camera') {
    // Set up a known table through the real proposal path, independent of the
    // manual-drag scenario. The camera assertions only need its committed pose.
    browser('seed-floor');
    await send('Put a table in front of me');
    await clickUi('ai-proposal-apply');
    const committed=browser('preview-fixture').committed;
    if (!committed) throw Error('Camera test table was not committed');
    await pinch({x:committed.x*.0254,y:.45,z:committed.y*.0254});
    check('camera test has a selected fixture',state(app).selectedId==='nearby-table');
    const moved=[committed.x,committed.y];
    check('camera opt-in keeps the Camera control disabled', !state(app).workspaceCamera && inspect(workspace, '#ai-look')?.state.disabled);
    browser('camera-enable');
    await clickUi('ai-close');
    await wrist();
    await clickUi('ask-ai');
    await clickUi('ai-look');
    await wrist();
    check('Camera opens a head-locked viewfinder, hides chat, and exposes Cancel on wrist',
      state(app).workspaceCamera && spatial().viewfinder?.visible && !shown('ai-send') && shown('ai-camera-cancel'));
    check('live uncropped camera preview has the exact shot aspect ratio',await waitUntil(()=>{const s=spatial();return s.liveCamera?.visible&&Math.abs((s.viewfinder.scale[0]*.64)/(s.viewfinder.scale[1]*.4)-168/104)<.02;}));
    await clickUi('ai-camera-cancel');
    check('Cancel returns to chat without taking a photo', await waitUntil(()=>!state(app).workspaceCamera && shown('ai-send')) && state(app).workspacePhotoCount===0);

    const selectedBefore = state(app).selectedId;
    const selectionBefore = state(app).selectionInfo;
    const takePhoto = async (button, gazeTarget) => {
      await clickUi(button);
      cli(['xr','look-at'],{device:'headset',target:gazeTarget});
      cli(['xr','set-transform'],{device:LEFT,position:{x:-.3,y:.9,z:-.1}});
      await sleep(300);
      // Head looks at a different subject from the hand. The shutter does not
      // require aiming and should never select the wall under this hand ray.
      await aim({x:1.25,y:1.1,z:-1.5});
      check('camera mode suppresses edit reticles', !spatial().pointer?.visible && !spatial().hover?.visible);
      await pinch({x:1.25,y:1.1,z:-1.5});
      if (!await waitUntil(()=>!state(app).workspaceCamera && shown('ai-send'))) throw Error('Viewfinder did not return after shutter');
    };
    const tableGaze={x:moved[0]*0.0254,y:.70,z:moved[1]*0.0254};
    await takePhoto('ai-look',tableGaze);
    check('first shutter attaches a thumbnail and preserves room selection and geometry',
      state(app).workspacePhotoCount===1 && state(app).selectedId===selectedBefore && state(app).selectionInfo===selectionBefore &&
      shown('ai-photo-remove-0') && shown('ai-photo-add') && inspect(workspace,'#ai-photos')?.state.visible && !spatial().viewfinder?.visible &&
      spatial().photoThumbnails.some(t=>t.texture && Math.abs(t.size?.[0]-84)<1 && Math.abs(t.size?.[1]-52)<1));
    await takePhoto('ai-photo-add',{x:.7,y:1.1,z:-2});
    check('second camera angle adds another thumbnail',state(app).workspacePhotoCount===2 && shown('ai-photo-remove-1'));
    browser('camera-fail-next');
    await takePhoto('ai-photo-add',{x:0,y:1.2,z:-2});
    check('failed capture returns to chat without losing existing photos',state(app).workspacePhotoCount===2 && /could not provide a camera frame/.test(status()));
    await send('Hold this request with photos');
    if (!await waitUntil(()=>browser('status').calls.at(-1)?.prompt==='Hold this request with photos')) throw Error('Photo request never reached provider');
    const photoCall=browser('status').calls.at(-1);
    check('in-flight photo request immediately clears the composer tray',state(app).workspacePhotoCount===0&&!shown('ai-photo-remove-0')&&inspect(workspace,'#ai-photos')?.state.displayed===false&&spatial().photoThumbnails.length===0);
    check('live request includes two distinct JPEGs and matching head-gaze metric contexts',
      photoCall.images.length===2 && photoCall.images[0]!==photoCall.images[1] && photoCall.images.every(i=>i.startsWith('data:image/jpeg;base64,')) &&
      photoCall.photos.length===2 && photoCall.photos.every((p,i)=>p.index===i && p.cameraPosition.length===3 && p.lookDirection.length===2) &&
      Math.hypot(photoCall.photos[0].lookDirection[0]-photoCall.photos[1].lookDirection[0],photoCall.photos[0].lookDirection[1]-photoCall.photos[1].lookDirection[1])>.1,
      JSON.stringify(photoCall.photos));
    await clickUi('ai-stop');
    check('Stop preserves both attached photos', state(app).workspacePhotoCount===2 && shown('ai-photo-remove-1'));
    await clickUi('ai-photo-remove-0');
    check('removing the first thumbnail preserves the second', state(app).workspacePhotoCount===1 && !shown('ai-photo-remove-1') && shown('ai-photo-remove-0'));
    await send('Describe attached photo');
    check('provider failure exposes Retry and keeps the original draft and photo', await waitUntil(()=>shown('ai-retry')) &&
      state(app).workspacePhotoCount===1 && browser('status').transcript==='Describe attached photo' &&
      !shown('ai-send') && status()?.includes('temporarily unavailable'));
    await clickUi('ai-retry');
    check('successful send transmits just the remaining JPEG with its original grounding and clears thumbnails',
      await waitUntil(()=>state(app).workspacePhotoCount===0 && !shown('ai-photo-add')) &&
      browser('status').calls.at(-1).images[0]===photoCall.images[1] &&
      JSON.stringify(browser('status').calls.at(-1).photos[0])===JSON.stringify({...photoCall.photos[1],index:0}) &&
      !inspect(workspace,'#ai-photos')?.state.visible && spatial().photoThumbnails.length===0);
    const retried = browser('status').calls.filter(call=>call.prompt==='Describe attached photo');
    check('Retry sends the same JPEG and prompt without a duplicate message or lost attachment', retried.length===3 &&
      retried.every(call=>call.images[0]===retried[0].images[0]) && users().filter(u=>u.text==='Describe attached photo').length===1 &&
      layout(workspace,'.chat-photo-badge').elements.some(el=>el.text==='1 photo') && !shown('ai-retry'));
    browser('attach-files');
    check('uploaded files and images share the attachment tray',await waitUntil(()=>shown('ai-file-remove-1')&&shown('ai-photo-remove-0')));
    await clickUi('ai-file-remove-0');
    check('file removal preserves the remaining file',await waitUntil(()=>!shown('ai-file-remove-1')&&inspect(workspace,'#ai-file-label-0')?.text.includes('takeoff.csv')));
    await clickUi('ai-photo-remove-0');
    check('uploaded image can be removed independently',state(app).workspacePhotoCount===0&&shown('ai-file-remove-0'));
    await send('Hold this request with files');
    check('in-flight file request hides the composer tray',await waitUntil(()=>browser('status').calls.at(-1)?.prompt==='Hold this request with files'&&!shown('ai-file-remove-0')&&!inspect(workspace,'#ai-photos')?.state.visible)&&browser('status').calls.at(-1).files[0].name==='takeoff.csv');
    await clickUi('ai-stop');
    check('Stop restores the exact file pill',await waitUntil(()=>shown('ai-file-remove-0')&&inspect(workspace,'#ai-file-label-0')?.text.includes('takeoff.csv')));
    await send('Read the attached takeoff');
    check('CSV reaches the provider, table renders, and file strip clears',await waitUntil(()=>!shown('ai-file-remove-0')&&layout(workspace,'.chat-markdown-table').elements.length>0)&&browser('status').calls.at(-1).files[0].name==='takeoff.csv');
    cli(['xr','look-at'],{device:'headset',target:{x:0,y:1.5,z:-2}});
    await wrist();
    await sleep(300);
    if (!hands) {
      await clickUi('ai-follow');
      await clickUi('ai-transcript');
      check('keyboard is visible before moving the AI panel',shown('key-q'));
      const pose = await gripPanel(workspace, 'ai-close', true);
      check('grip moves the workspace and release preserves its position and orientation', pose.nativeGrabbed && pose.movement > 0.12 && pose.releasedMovement < 0.025 && pose.releasedRotation < 0.02 && pose.depthMovement > 0.1 && pose.pullMovement > 0.06 && pose.upright && pose.facing > .995 && pose.reach >= .45 && pose.reach <= 2.5,
        JSON.stringify(pose));
      check('manual grip disables Follow', !hasFollower() && followLabel() === 'Follow off');
      check('moving the AI panel hides the keyboard rather than orphaning it',!shown('key-q')&&shown('ai-transcript'));
    }
    await clickUi('ai-follow');
    await clickUi('ai-close');
    check('closing Ask AI removes Follow', !hasFollower());
  }

  const errors = errorsSinceReload();
  check('no app console errors through the live flow', errors.length === 0, errors.join(' | '));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    if (cli(['xr', 'status']).result.sessionActive) cli(['xr', 'exit'], {});
    browser('restore');
  } catch (error) {
    console.error('Could not restore the emulator after the AI scenario', error);
    process.exitCode = 1;
  }
}
process.exit(failed() || process.exitCode ? 1 : 0);
