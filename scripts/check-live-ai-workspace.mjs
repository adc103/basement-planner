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
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { typed: input.value };
    }
    if (action === 'status') {
      const input = document.querySelector('input[aria-label="Design request"]');
      return { calls: window.plannerAIScenario.calls, transcript: input?.value };
    }
    if (action === 'phase-two') return window.plannerAIScenario.phaseTwo();
    if (action === 'restore') {
      window.plannerAIScenario?.restore();
      return { restored: true };
    }
    if (action !== 'install') throw new Error('Unknown AI scenario action');

    // Load Vite modules while the browser is idle, before the immersive session.
    const { planSpace } = await import('/src/app/plan-space.ts');
    const { appContext } = await import('/src/app/context.ts');
    const baseUrl = 'https://planner-live-ai-test.invalid/v1';
    const key = 'bp:ai-config:v1';
    const saved = localStorage.getItem(key);
    const originalFetch = window.fetch;
    const calls = [];
    localStorage.setItem(key, JSON.stringify({ provider: 'custom', apiKey: 'mock-scenario-key', baseUrl, model: 'mock-vision' }));
    window.plannerAIScenario = {
      calls,
      phaseTwo() {
        const { session } = appContext();
        const model = planSpace.getObjectByName('FixtureModel:phase-two-chair');
        const ceiling = planSpace.getObjectByName('Ceilings');
        const variants = session.readLayoutVariants();
        const saved = variants.list.find((entry) => entry.name === 'Add a chair and finish the studio');
        return {
          modelParts: model?.children.length ?? 0,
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
      if (retryStopped) return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'Ready to continue.' }) } }] });
      if (prompt === 'Add a chair and finish the studio') {
        const room = context.plan.rooms[0];
        const changes = [
          { kind: 'defineModel', id: 'phase-two-oak-chair', model: {
            bounds: [20, 20, 34], materials: { oak: { finish: 'wood', color: '#885a35' } },
            parts: [
              { type: 'box', size: [20, 20, 2], pos: [0, 0, 18], material: 'oak' },
              { type: 'box', size: [20, 2, 15], pos: [0, 9, 26.5], material: 'oak' },
              { type: 'box', size: [2, 2, 17], pos: [8, 8, 8.5], material: 'oak', mirrorX: true },
              { type: 'box', size: [2, 2, 17], pos: [8, -8, 8.5], material: 'oak', mirrorX: true },
            ],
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
