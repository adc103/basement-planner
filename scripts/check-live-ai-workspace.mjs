// The emulator drives the headset controls. This companion script supplies
// deterministic provider replies and types into the native input after focus.
export default async function checkLiveAIWorkspace({ page, frame }) {
  const action = process.env.BP_SCENARIO_AI_ACTION;
  const prompt = process.env.BP_SCENARIO_AI_PROMPT;
  return (frame ?? page).evaluate(({ action, prompt }) => {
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
    if (action === 'restore') {
      window.plannerAIScenario?.restore();
      return { restored: true };
    }
    if (action !== 'install') throw new Error('Unknown AI scenario action');

    const baseUrl = 'https://planner-live-ai-test.invalid/v1';
    const key = 'bp:ai-config:v1';
    const saved = localStorage.getItem(key);
    const originalFetch = window.fetch;
    const calls = [];
    localStorage.setItem(key, JSON.stringify({ provider: 'custom', apiKey: 'mock-scenario-key', baseUrl, model: 'mock-vision' }));
    window.plannerAIScenario = {
      calls,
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
      if (prompt.startsWith('Hold this request')) {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
          call.canceled = true;
          reject(options.signal.reason);
        }, { once: true }));
      }
      const height = prompt === 'Make this wall 106 inches' ? 106 : prompt === 'Make it 110 inches instead' ? 110 : undefined;
      const result = height
        ? { reply: `I suggest ${height} inches.`, proposal: { summary: `Set wall to ${height} inches`, changes: [{ kind: 'wallHeight', id: wall.id, height }] } }
        : { reply: [
          `# The wall is ${wall.height} inches tall.`, '',
          ...Array.from({ length: 16 }, (_, i) => `- **Detail ${i + 1}** about the wall and its surrounding space.`),
          '', 'End of the layout notes.',
        ].join('\n') };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    };
    return { installed: true };
  }, { action, prompt });
}
