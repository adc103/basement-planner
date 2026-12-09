// The emulator drives the headset controls. This companion script supplies
// deterministic provider replies and types into the native input after focus.
export default async function checkLiveAIWorkspace({ page, frame }) {
  const action = process.env.BP_SCENARIO_AI_ACTION;
  const prompt = process.env.BP_SCENARIO_AI_PROMPT;
  return (frame ?? page).evaluate(async ({ action, prompt }) => {
    if (action === 'type') {
      const input = document.querySelector('input[aria-label="Design request"]');
      if (!input || input.disabled) throw new Error('The workspace input must be enabled before setting its text');
      input.value = prompt;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: prompt ? 'insertText' : 'deleteContentBackward' }));
      return { typed: input.value };
    }
    if (action === 'status') {
      const input = document.querySelector('input[aria-label="Design request"]');
      return { calls: window.plannerAIScenario.calls, transcript: input?.value, focused: input === document.activeElement, voiceReplies: JSON.parse(localStorage.getItem('bp:ai-workspace')??'{}').voiceReplies === true };
    }
    if (action === 'marks') return window.plannerAIScenario.markStatus();
    if (action === 'phase-two') return window.plannerAIScenario.phaseTwo();
    if (action === 'unnamed-floor') return window.plannerAIScenario.unnamedFloor();
    if (action === 'seed-floor') return window.plannerAIScenario.seedFloor();
    if (action === 'restore') {
      window.plannerAIScenario?.restore();
      return { restored: true };
    }
    if (action === 'check-sandbox') {
      const { prepareModelScript, executeModelScript } = await import('/src/plan/model-sandbox.ts');
      const isolated = await executeModelScript('if(typeof localStorage!=="undefined" || typeof parent!=="undefined") throw Error("parent storage exposed"); add(new THREE.BoxGeometry(1,1,1));');
      let timedOut=false, rejectedOverflow=false;
      try {await executeModelScript('while(true){}', undefined, 300);} catch(e){timedOut=/timed out/i.test(e.message);}
      try {await prepareModelScript({kind:'script',bounds:[20,20,20],code:'for(let i=0;i<20;i++) add(new THREE.SphereGeometry(10,48,32))'});} catch(e){rejectedOverflow=/25,000 triangles/.test(e.message);}
      if(isolated.length!==1||!timedOut||!rejectedOverflow) throw Error('Sandbox budget or opaque-origin isolation failed');
      return { isolated: true, timedOut, rejectedOverflow };
    }
    if (action === 'install' && window.plannerAIScenario) return { installed: true };
    if (action !== 'install') throw new Error('Unknown AI scenario action');

    // Load Vite modules while the browser is idle, before the immersive session.
    const { planSpace } = await import('/src/app/plan-space.ts');
    const { appContext } = await import('/src/app/context.ts');
    const { addWallBetween } = await import('/src/core/ops.ts');
    if (window.plannerAIScenario) return { installed: true };
    const baseUrl = 'https://planner-live-ai-test.invalid/v1';
    const key = 'bp:ai-config:v1';
    const saved = localStorage.getItem(key);
    const originalFetch = window.fetch;
    const calls = [];
    localStorage.setItem(key, JSON.stringify({ provider: 'custom', apiKey: 'mock-scenario-key', baseUrl, model: 'mock-vision' }));
    window.plannerAIScenario = {
      calls,
      markStatus() {
        const mesh = planSpace.getObjectByName('AI saved marks');
        return { vertices: mesh?.geometry.getAttribute('position')?.count ?? 0, visible: mesh?.visible && mesh?.parent?.visible };
      },
      seedFloor() {
        const { session } = appContext();
        session.store.edit('Seed unnamed gapped floor',draft=>{
          const points=[{x:0,y:0},{x:120,y:0},{x:120,y:-120},{x:0,y:-120}];
          for(let i=0;i<3;i++)addWallBetween(draft,points[i],points[i+1],{height:96,thickness:4.5});
        });
        return {rooms:session.store.plan.rooms.length};
      },
      unnamedFloor() {
        const {session}=appContext();
        const floor=planSpace.getObjectByName('RoomFloorFinishes');
        const base=session.store.plan;
        return {rooms:base.rooms.length,finish:base.settings.defaultFloorFinish,preview:session.review.previewPlan?.settings.defaultFloorFinish,visible:floor?.visible,vertices:floor?.geometry.getAttribute('position')?.count??0};
      },
      phaseTwo() {
        const { session } = appContext();
        const model = planSpace.getObjectByName('FixtureModel:phase-two-chair');
        const ceiling = planSpace.getObjectByName('Ceilings');
        const variants = session.readLayoutVariants();
        const saved = variants.list.find((entry) => entry.name === 'Add a chair and finish the studio');
        return {
          modelParts: model?.children.length ?? 0,
          solid: model?.children.every(m=>!m.material.transparent && m.material.depthWrite && m.material.opacity===1) ?? false,
          ceilingVertices: ceiling?.geometry.getAttribute('position')?.count ?? 0,
          active: variants.active,
          activeHasFixture: session.store.plan.fixtures.some((fixture) => fixture.id === 'phase-two-chair'),
          activeHasModel: !!session.store.plan.models['phase-two-oak-chair'],
          savedFixture: saved?.plan?.fixtures.find((fixture) => fixture.id === 'phase-two-chair'),
          savedRoom: saved?.plan?.rooms.find((room) => room.name === 'Studio'),
          pickerRefreshed: [...document.querySelectorAll('#variant-picker option')].some((option) => option.value === saved?.id),
        };
      },
      restore() {
        window.fetch = originalFetch;
        if (saved === null) localStorage.removeItem(key);
        else localStorage.setItem(key, saved);
        delete window.plannerAIScenario;
      },
    };
    window.fetch = async (url, options) => {
      if (url !== baseUrl + '/chat/completions') return originalFetch(url, options);
      const request = JSON.parse(options.body);
      const [rawContext, prompt] = request.messages.at(-1).content.split('\n\nUser request:\n');
      const context = JSON.parse(rawContext.slice(rawContext.indexOf('{')));
      const wall = context.plan.walls.find(({ id }) => id === context.plan.selection?.id);
      const call = {
        prompt,
        selected: context.plan.selection?.kind,
        viewer: context.plan.viewer,
        stream: request.stream,
        height: wall?.height,
        marks: context.plan.marks.map((mark) => mark.kind),
        priorSummary: context.activeProposal?.summary,
        history: request.messages.slice(1, -1),
        jsonMode: request.response_format?.type === 'json_object',
        authenticated: new Headers(options.headers).get('authorization') === 'Bearer mock-scenario-key',
        model: request.model,
        canceled: false,
      };
      calls.push(call);
      const retryStopped = prompt === 'Hold this request until Stop' && calls.some((item) => item.prompt === prompt && item.canceled);
      if (prompt.startsWith('Hold this request') && !retryStopped) {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
          call.canceled = true;
          reject(options.signal.reason);
        }, { once: true }));
      }
      if(prompt==='Stream a thought'){
        const encoder=new TextEncoder();
        const chunk=delta=>encoder.encode('data: '+JSON.stringify({choices:[{index:0,delta}]})+'\n\n');
        let timer;
        return new Response(new ReadableStream({
          start(controller){
            controller.enqueue(chunk({reasoning:'Checking doorway clearance against the wall...'}));
            timer=setTimeout(()=>{controller.enqueue(chunk({content:JSON.stringify({reply:'The clearance looks good in the recorded plan.'})}));controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close();},6500);
          },
          cancel(){clearTimeout(timer);}
        }),{headers:{'content-type':'text/event-stream'}});
      }
      if (prompt === 'Put a table in front of me') {
        const [x,y] = context.plan.viewer.inFrontPoint;
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Here is a table in front of you.',proposal:{summary:'Place table nearby',changes:[{
          kind:'placeFixture',fixture:{id:'nearby-table',category:'table',kind:'new',shape:'box',x,y,z:0,width:30,depth:24,height:30,
            yaw:context.plan.viewer.facingViewerYaw,attachment:{kind:'floor'}}
        }]}})}}]});
      }
      if(prompt==='Finish whole floor')return Response.json({choices:[{message:{content:JSON.stringify({reply:'I suggest vinyl plank throughout.',proposal:{summary:'Finish whole floor',changes:[{kind:'setDefaultFloorFinish',finish:'lvp'}]}})}}]});
      if (retryStopped) return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'Ready to continue.' }) } }] });
      if (prompt === 'Add a chair and finish the studio') {
        const room = context.plan.rooms[0];
        const changes = [
          { kind: 'defineModel', id: 'phase-two-oak-chair', model: {
            kind: 'script', bounds: [20,20,34],
            code: `add(roundedBox(20,20,2,.5),{color:'#885a35',finish:'wood',pos:[0,0,18]}); for(const x of [-8,8]) for(const y of [-8,8]) add(new THREE.BoxGeometry(2,2,17),{color:'#885a35',finish:'wood',pos:[x,y,8.5]}); add(roundedBox(20,2,15,.5),{color:'#885a35',finish:'wood',pos:[0,9,26.5]});`,

          } },
          { kind: 'placeFixture', fixture: { id: 'phase-two-chair', assetId: 'phase-two-oak-chair', category: 'chair',
            kind: 'new', shape: 'box', x: 25, y: -75, z: 0, width: 20, depth: 20, height: 34, attachment: { kind: 'floor' } } },
          { kind: 'upsertRoom', id: room.id, seed: { x: room.seed[0], y: room.seed[1] }, name: 'Studio', ref: 'studio' },
          { kind: 'setCeiling', roomId: 'studio', ceilingType: 'drop', ceilingHeight: 90 },
        ];
        const content = JSON.stringify({ reply: 'The preview adds an oak chair and a drop ceiling.', proposal: { summary: prompt, changes } });
        return Response.json({ choices: [{ message: { content } }] });
      }
      if (prompt === 'Material takeoff') return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'The plan has no material quantities yet.' }) } }] });
      if (prompt === 'Summarize that in a few points.') {
        const content = JSON.stringify({ reply: ['# Wall summary', '', ...Array.from({ length: 5 }, (_, i) =>
          `- Point ${i + 1}: The wall stays in this layout.`), '', 'End of the summary.'].join('\n') });
        return Response.json({ choices: [{ message: { content } }] });
      }
      const height = prompt === 'Make this wall 106 inches' ? 106 : prompt === 'Make it 110 inches instead' ? 110 : undefined;
      const result = height
        ? { reply: `I suggest ${height} inches.`, proposal: { summary: `Set wall to ${height} inches`, changes: [{ kind: 'wallHeight', id: wall.id, height }] } }
        : { reply: [
          `# The wall is ${wall.height} inches tall.`, '',
          ...Array.from({ length: 26 }, (_, i) => `- **Detail ${i + 1}** about the wall and its surrounding space.`),
          '', 'End of the layout notes.',
        ].join('\n') };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    };
    return { installed: true };
  }, { action, prompt });
}
