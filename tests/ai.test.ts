import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAIClient, jpegMessage, testConnection, AI_TOKEN_BUDGET } from '../src/ai/client';
import { AI_CONFIG_KEY, defaultAIConfig, isLiveAI, loadAIConfig, normalizeAIConfig, saveAIConfig } from '../src/ai/config';
import { completeOpenRouterSignIn, OPENROUTER_PKCE_KEY, openRouterSignInUrl, pkceChallenge } from '../src/ai/openrouter-auth';
import * as sandbox from '../src/plan/model-sandbox';
import { VoicePlayback } from '../src/ai/voice';
import { aiService, parseAIResponse } from '../src/ai/service';
import { buildReport, debugLog } from '../src/app/debug-report';
import { createPlanSession } from '../src/app/planSession';
import { saveWorkspacePreferences } from '../src/app/workspace-preferences';
import { addWallBetween } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';

const KEY = 'test-provider-key-secret-57830';
const config = { ...defaultAIConfig('openrouter'), apiKey: KEY };
const local = defaultAIConfig('custom');
const ping = [{ role: 'user', content: 'Reply in JSON.' }] as const;
const response = (body: unknown, status = 200) => Response.json(body, { status });
const completion = (message: string) => response({ choices: [{ message: { content: message } }] });
const model = (value: unknown) => completion(JSON.stringify(value));

function storage() {
  const values = new Map<string, string>();
  return {
    values,
    get length() { return values.size; },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('OpenAI-compatible client', () => {
  it('sends OpenRouter attribution, an abort signal and an inlined JPEG', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(model({ reply: 'OK' }));
    const controller = new AbortController();
    const photo = new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' });
    const message = await jpegMessage('Check this wall.', photo, controller.signal);
    const client = createAIClient({ ...config, baseUrl: 'https://unrelated.invalid' }, {
      fetch, origin: 'https://planner.test/path/?code=private',
    });
    await client.complete([message], controller.signal);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init).toMatchObject({method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${KEY}`);
    expect(headers.get('HTTP-Referer')).toBe('https://planner.test');
    expect(headers.get('X-Title')).toBe('Basement Planner');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: config.model, response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [
        { type: 'text', text: 'Check this wall.' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==' } },
      ] }],
    });
  });

  it('encodes one through four separate ordered image blocks and forwards matching metric context', async () => {
    const photos = Array.from({length:4}, (_, i) => new Blob([new Uint8Array([255,216,i,217])], {type:'image/jpeg'}));
    for (let count = 1; count <= 4; count++) {
      const message = await jpegMessage('Describe these angles', photos.slice(0,count));
      expect(message.content).toEqual([{type:'text',text:'Describe these angles'}, ...photos.slice(0,count).map((_, i) => ({
        type:'image_url', image_url:{url:'data:image/jpeg;base64,'+btoa(String.fromCharCode(255,216,i,217))}
      }))]);
    }
    await expect(jpegMessage('Too many', [...photos, photos[0]!])).rejects.toThrow('four');
    const contexts = photos.map((blob,i) => ({blob, context:{cameraPosition:[i,12,60] as [number,number,number],
      lookDirection:[0,-1] as [number,number], roomId:null, centerHit:null}}));
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(model({reply:'Looks good'}));
    await aiService.ask({config, plan:createEmptyPlan(), marks:[], selection:null, prompt:'Describe angles', photos:contexts}, {fetch});
    const message = JSON.parse(String(fetch.mock.calls[0]![1]?.body)).messages.at(-1).content;
    expect(message.filter((part: {type:string})=>part.type==='image_url')).toHaveLength(4);
    const payload = JSON.parse(message[0].text.split('\n\nUser request:')[0].split('JSON):\n')[1]);
    expect(payload.photoAttached).toBe(true);
    expect(payload.photos).toEqual(contexts.map(({context}, index)=>({index,...context})));
  });

  it('uses OpenAI and custom endpoints with only their applicable headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(completion('pong')).mockResolvedValueOnce(completion('pong'));
    await testConnection({ ...defaultAIConfig('openai'), apiKey: KEY, baseUrl: 'https://wrong.invalid/v1' }, undefined, { fetch });
    await testConnection({ ...local, baseUrl: 'http://localhost:1234/v1/' }, undefined, { fetch });
    const [[openAI, direct], [custom, localInit]] = fetch.mock.calls;
    expect(openAI).toBe('https://api.openai.com/v1/chat/completions');
    expect(new Headers(direct?.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    expect(new Headers(direct?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(direct?.body)).max_completion_tokens).toBe(384);
    expect(custom).toBe('http://localhost:1234/v1/chat/completions');
    expect(new Headers(localInit?.headers).get('authorization')).toBeNull();
    expect(new Headers(localInit?.headers).get('content-type')).toBe('application/json');
  });

  it('retries only format rejections without JSON mode and remembers the fallback', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response({ error: { message: 'Unsupported parameter response_format' } }, 400))
      .mockResolvedValueOnce(model({ reply: 'OK' })).mockResolvedValueOnce(model({ reply: 'Again' }));
    const client = createAIClient(local, { fetch });
    await client.complete(ping);
    await client.complete(ping);
    const [first, retry, next] = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(first.response_format).toEqual({ type: 'json_object' });
    expect(retry).not.toHaveProperty('response_format');
    expect(next).toEqual(retry);
  });

  it.each([
    [401, { error: 'bad-token' }, /API key/],
    [404, { error: { code: 'model_not_found' } }, /model could not be found/],
    [429, { error: 'busy' }, /rate limited/],
    [503, null, /temporarily unavailable/],
  ])('translates HTTP %i without echoing provider error data', async (status, body, message) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response(body, status));
    await expect(testConnection(config, undefined, { fetch })).rejects.toThrow(message);
    expect(fetch).toHaveBeenCalledTimes(status === 429 || status >= 500 ? 2 : 1);
  });

  it('gives network and custom CORS guidance and honors cancellation before and during fetch', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError(`network ${KEY}`));
    await expect(testConnection(local, undefined, { fetch })).rejects.toThrow(/CORS/);
    await expect(testConnection(config, undefined, { fetch })).rejects.toThrow(/internet connection/);
    const aborted = new AbortController();
    aborted.abort();
    fetch.mockClear();
    await expect(testConnection(config, aborted.signal, { fetch })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();

    const live = new AbortController();
    const pending = vi.fn<typeof globalThis.fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    const waiting = testConnection(config, live.signal, { fetch: pending });
    await vi.waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    live.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(pending).toHaveBeenCalledTimes(1);
  });


  it('streams provider reasoning and JSON content, and falls back if streaming is unsupported', async () => {
    const chunk = (delta: unknown) => `data: ${JSON.stringify({choices:[{delta,index:0}]})}\n\n`;
    const response = new Response(chunk({reasoning:'Checking doorway clearance'}) + chunk({content:'{"reply":"Clear."}'}) + 'data: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response);
    const onThought = vi.fn();
    expect(await createAIClient(config,{fetch}).complete(ping,undefined,8192,onThought)).toBe('{"reply":"Clear."}');
    expect(onThought).toHaveBeenLastCalledWith('Checking doorway clearance', 'Checking doorway clearance');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).stream).toBe(true);
    fetch.mockResolvedValueOnce(Response.json({error:{message:'Streaming not supported'}},{status:400})).mockResolvedValueOnce(model({reply:'OK'}));
    expect(await createAIClient(local,{fetch}).complete(ping)).toBe('{"reply":"OK"}');
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).stream).toBe(false);
  });
  it('keeps a keyless local custom endpoint live and guards remote and malformed URLs', async () => {
    expect(isLiveAI(local)).toBe(true);
    expect(isLiveAI({ ...defaultAIConfig('openai') })).toBe(false);
    expect(() => normalizeAIConfig({ ...local, baseUrl: 'https://user:pass@server.invalid/?token=x' })).toThrow(/credentials/);
    expect(() => normalizeAIConfig({ ...local, baseUrl: 'http://remote.invalid/v1' })).toThrow(/HTTPS/);
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(testConnection({ ...local, baseUrl: 'https://remote.invalid/v1' }, undefined, { fetch })).rejects.toThrow(/API key/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('OpenRouter PKCE', () => {
  it('uses the RFC 7636 SHA-256 challenge and creates independent URL-safe state', async () => {
    await expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).resolves.toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const transient = storage();
    const redirect = new URL(await openRouterSignInUrl('https://planner.test/app/?dev', transient));
    const pending = JSON.parse(transient.getItem(OPENROUTER_PKCE_KEY)!);
    const callback = new URL(redirect.searchParams.get('callback_url')!);
    expect(redirect.origin + redirect.pathname).toBe('https://openrouter.ai/auth');
    expect(redirect.searchParams.get('code_challenge_method')).toBe('S256');
    expect(redirect.searchParams.get('code_challenge')).toBe(await pkceChallenge(pending.verifier));
    expect(callback.searchParams.get('state')).toBe(pending.state);
    expect(pending.state).not.toBe(pending.verifier);
    expect(redirect.href).not.toContain(pending.verifier);
  });

  it('cleans the URL synchronously, consumes state, and stores only the exchanged key with the chosen model', async () => {
    const transient = storage(), persistent = storage();
    const redirect = new URL(await openRouterSignInUrl('https://planner.test/app/?dev#ai', transient, { model: 'my-vision-model', sttModel:'voice-in', ttsModel:'voice-out', ttsVoice:'Kore' }));
    const callback = new URL(redirect.searchParams.get('callback_url')!);
    callback.searchParams.set('code', 'one-use-oauth-code');
    const { verifier } = JSON.parse(transient.getItem(OPENROUTER_PKCE_KEY)!);
    const replace = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      expect(replace).toHaveBeenCalledWith('https://planner.test/app/?dev=#ai');
      expect(transient.getItem(OPENROUTER_PKCE_KEY)).toBeNull();
      return response({ key: KEY });
    });
    await expect(completeOpenRouterSignIn({ url: callback.href, replace, session: transient, storage: persistent }, fetch)).resolves.toBe(true);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://openrouter.ai/api/v1/auth/keys');
    expect(JSON.parse(String(init?.body))).toEqual({ code: 'one-use-oauth-code', code_verifier: verifier, code_challenge_method: 'S256' });
    expect(loadAIConfig(persistent)).toMatchObject({ provider: 'openrouter', apiKey: KEY, model: 'my-vision-model', sttModel:'voice-in', ttsModel:'voice-out', ttsVoice:'Kore' });
    expect(persistent.values.size).toBe(1);
  });

  it('cleans rejected callbacks and prevents state mismatch and replay', async () => {
    const transient = storage(), persistent = storage();
    await openRouterSignInUrl('https://planner.test/', transient);
    const replace = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>();
    const nav = { url: 'https://planner.test/?code=unexpected&state=wrong', replace, session: transient, storage: persistent };
    await expect(completeOpenRouterSignIn(nav, fetch)).rejects.toThrow(/could not be verified/);
    await expect(completeOpenRouterSignIn(nav, fetch)).rejects.toThrow(/expired/);
    expect(replace).toHaveBeenCalledWith('https://planner.test/');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('design assistant service', () => {
  it('strips fenced JSON and validates reply and proposal independently', () => {
    const plan = createEmptyPlan();
    expect(parseAIResponse('\n```json\n{"reply":"36 inches."}\n```\n', plan)).toEqual({ result: { reply: '36 inches.' } });
    expect(parseAIResponse('{"reply":"I can try.","proposal":{"summary":"x","changes":[{"kind":"bogus"}]}}', plan)).toMatchObject({
      reply: 'I can try.', error: expect.stringContaining('changes'),
    });
    expect(parseAIResponse('{"reply":"   "}', plan)).toHaveProperty('error');
  });

  it('repairs a dry-run failure once using the exact error and the current proposal and history', async () => {
    const store = new PlanStore(createEmptyPlan());
    const wall = store.edit('Wall', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 }))!;
    const plan = store.plan;
    const first = { reply: 'I drafted an edit.', proposal: { summary: 'Adjust wall', changes: [{ kind:'patchWall',id:'missing',patch:{height:90}}] } };
    const corrected = { reply: 'Drafted a 90-inch wall.', proposal: { summary: 'Adjust wall', changes: [{ kind:'patchWall',id:wall,patch:{height:90}}] } };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(model(first)).mockResolvedValueOnce(model(corrected));
    const onProgress = vi.fn();
    const result = await aiService.ask({
      config, plan, onProgress, selection: { kind: 'wall', id: wall }, marks: [], prompt: 'Make it shorter.',
      activeProposal: { summary: 'Raise the wall', changes: [{ kind:'patchWall',id:wall,patch:{height:100}}] },
      history: Array.from({ length: 8 }, (_, i) => ({ prompt: `Question ${i}`, reply: `Answer ${i}` })),
    }, { fetch });
    expect(result).toEqual(corrected);
    expect(onProgress.mock.calls.flat()).toEqual(['prepare', 'waiting', 'checking', 'repairing', 'checking']);
    expect(store.plan).toBe(plan);
    expect(store.plan.walls[0]?.height).toBe(96);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [initial, retry] = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(initial.max_tokens).toBe(16384);
    expect(retry.max_tokens).toBe(AI_TOKEN_BUDGET);
    expect(initial.messages).toHaveLength(14);
    expect(initial.messages[1]).toMatchObject({ content: 'Question 2' });
    expect(initial.messages.at(-1).content).toContain('Raise the wall');
    expect(initial.messages.at(-1).content).toContain('Make it shorter.');
    expect(retry.messages.at(-1).content).toContain('Choose a wall that exists and is unlocked.');
  });

  it('uses at most two hidden repairs, including malformed JSON and invalid operation IDs', async () => {
    const good={reply:'Floors updated.',proposal:{summary:'Floor finish',changes:[{kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:true}}]}};
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(completion('not json'))
      .mockResolvedValueOnce(model({reply:'Wall edit',proposal:{summary:'Fix',changes:[{kind:'patchWall',id:'missing',patch:{height:100}}]}}))
      .mockResolvedValueOnce(model(good));
    const result=await aiService.ask({config,plan:createEmptyPlan(),selection:null,marks:[],prompt:'Flooring'},{fetch});
    expect(result).toEqual(good);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).messages.at(-1).content).toContain('Choose a wall');
  });

  it('feeds exact sandbox compiler errors into hidden repair before approving a model', async () => {
    const proposed=(code:string)=>({reply:'Furniture preview',proposal:{summary:'Custom table',changes:[{kind:'defineModel',id:'custom-table',model:{kind:'script',bounds:[24,24,30],code}}]}});
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(model(proposed('const x = ;'))).mockResolvedValueOnce(model(proposed('add(new THREE.BoxGeometry(24,24,30));')));
    const prepare=vi.spyOn(sandbox,'prepareModelScript').mockRejectedValueOnce(new Error('Unexpected token ;')).mockResolvedValueOnce([]);
    try {
      const result=await aiService.ask({config,plan:createEmptyPlan(),selection:null,marks:[],prompt:'Make a custom table.'},{fetch});
      expect(result.proposal?.changes[0]).toMatchObject({model:{code:'add(new THREE.BoxGeometry(24,24,30));'}});
      expect(prepare).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).messages.at(-1).content).toContain('Model custom-table: Unexpected token ;');
    } finally {prepare.mockRestore();}
  });

  it('repairs a Phase 2 proposal with a malformed model reference once', async () => {
    const fixture = { id: 'workbench', kind: 'new', shape: 'box', category: 'table', x: 50, y: 40, z: 0,
      width: 60, depth: 30, height: 30, attachment: { kind: 'floor' } };
    const proposal = (assetId: string) => ({
      reply: 'I placed a workbench in the preview.',
      proposal: { summary: 'Add a workbench', changes: [{ kind: 'placeFixture', fixture: { ...fixture, assetId } }] },
    });
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(model(proposal('unknown-bench'))).mockResolvedValueOnce(model(proposal('table')));
    const plan = createEmptyPlan();
    const answer = await aiService.ask({ config, plan, selection: null, marks: [], prompt: 'Add a workbench.' }, { fetch });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String(fetch.mock.calls[1][1]?.body)).toContain('unknown-bench');
    expect(String(fetch.mock.calls[1][1]?.body)).toContain('Define it before using it.');
    expect(answer.proposal?.changes[0]).toMatchObject({ fixture: { assetId: 'table' } });
    expect(plan.fixtures).toEqual([]);
  });

  it('keeps parsed replies when both repair attempts fail, including a transport failure', async () => {
    const input = { config, plan: createEmptyPlan(), selection: null, marks: [], prompt: 'Move the wall.' };
    for (const retry of [model({ reply: 'Here is a safer idea.', proposal: [] }), new TypeError('offline')]) {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(model({ reply: 'Try a shorter wall.', proposal: [] }));
      if (retry instanceof Error) fetch.mockRejectedValueOnce(retry);
      else fetch.mockResolvedValueOnce(retry).mockResolvedValueOnce(retry.clone());
      const answer = await aiService.ask(input, { fetch });
      expect(answer.reply).toMatch(/idea|shorter wall/);
      expect(answer.issue).toMatch(/proposal could not/);
      expect(answer.proposal).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(retry instanceof Error ? 2 : 3);
    }
  });
});

describe('credential storage', () => {
  it('retains AI config across startup and excludes keys from exports, backups, workspace drafts and debug reports', () => {
    const db = storage();
    vi.stubGlobal('localStorage', db);
    saveAIConfig(config);
    expect(loadAIConfig().apiKey).toBe(KEY);
    const session = createPlanSession({ storage: db });
    session.startOver();
    expect(session.exportJson()).not.toContain(KEY);
    expect(JSON.stringify(session.backups())).not.toContain(KEY);
    saveWorkspacePreferences({ draft: `draft with ${KEY}`, camera: false });
    expect(db.getItem('bp:ai-workspace')).not.toContain(KEY);
    expect([...db.values].filter(([, value]) => value.includes(KEY)).map(([name]) => name)).toEqual([AI_CONFIG_KEY]);

    debugLog.errors.push({ at: '12:10:00', text: `Unexpected key ${KEY}` });
    try {
      const report = buildReport({ plan: { walls: 0, real: 0, removed: 0, openings: 0, rooms: 0, updatedAt: 'now' }, capture: 'none', xr: 'none' },
        { userAgent: 'Test', url: `https://planner.test/?api_key=${KEY}&code=private-code`, version: '1' });
      expect(report).not.toContain(KEY);
      expect(report).not.toContain('private-code');
      expect(report).toContain('[redacted]');
    } finally {
      debugLog.errors.pop();
      session.dispose();
    }
  });
});

describe('resilient AI requests and voice', () => {
  it('uses 16384 tokens by default and rejects truncated responses', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch.mockResolvedValueOnce(model({reply:'OK'}));
    await createAIClient(config,{fetch}).complete(ping);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).max_tokens).toBe(16384);
    fetch.mockResolvedValueOnce(model({reply:'OK'}));
    await createAIClient({...defaultAIConfig('openai'),apiKey:KEY},{fetch}).complete(ping);
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body)).max_completion_tokens).toBe(16384);
    fetch.mockResolvedValueOnce(Response.json({choices:[{finish_reason:'length',message:{content:'{"reply":"Truncated'}}]}));
    await expect(createAIClient(config,{fetch}).complete(ping)).rejects.toThrow(/truncated/i);
    fetch.mockResolvedValueOnce(new Response('data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n', {headers:{'content-type':'text/event-stream'}}));
    await expect(createAIClient(config,{fetch}).complete(ping)).rejects.toThrow(/truncated/i);
  });

  it('extracts balanced objects with surrounding prose, fences, braces in escaped strings, and refuses unfinished JSON', () => {
    const plan = createEmptyPlan();
    const reply = 'A {box} with "quoted" text and a \\ backslash.';
    expect(parseAIResponse('Here you go {not JSON}.\n' + '\x60\x60\x60json\n' + JSON.stringify({reply}) + '\n\x60\x60\x60\nEnjoy!',plan)).toEqual({result:{reply}});
    expect(parseAIResponse('Before {"reply":"OK","proposal":{"summary":"truncated"',plan)).toHaveProperty('error');
    expect(parseAIResponse('Before {"proposal":{"reply":"nested"}',plan)).toHaveProperty('error');
  });

  it('throws a retryable failure if all malformed replies fail repair', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async()=>completion('not parseable'));
    await expect(aiService.ask({config,plan:createEmptyPlan(),selection:null,marks:[],prompt:'Build it'},{fetch})).rejects.toThrow(/usable JSON/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each(['openrouter','openai','custom'] as const)('falls back to browser speech when %s speech fails, and surfaces a second failure',async provider=>{
    const speak = vi.fn(), cancel = vi.fn(), status = vi.fn();
    class Utterance { onstart: (()=>void)|null=null; onend: (()=>void)|null=null; onerror: ((event:{error:string})=>void)|null=null; constructor(readonly text:string) {} }
    vi.stubGlobal('SpeechSynthesisUtterance',Utterance);
    vi.stubGlobal('speechSynthesis',{speak,cancel});
    const playback=new VoicePlayback(undefined,status);
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({error:{message:'Unsupported speech model'}},{status:404}));
    try {
      await playback.play({...defaultAIConfig(provider),apiKey:KEY},'A table.',{fetch});
      expect(speak).toHaveBeenCalledOnce();
      const speech=speak.mock.calls[0][0] as Utterance;
      expect(speech.text).toBe('A table.');
      expect(status).toHaveBeenLastCalledWith({route:'device',message:expect.stringMatching(/HTTP 404.*device voice/)});
      speech.onerror?.({error:'voice-unavailable'});
      expect(playback.active).toBe(false);
      expect(status).toHaveBeenLastCalledWith({route:'error',message:expect.stringMatching(/HTTP 404.*voice-unavailable/)});
      expect(cancel).toHaveBeenCalled();
    } finally { playback.stop(); vi.unstubAllGlobals(); }
  });
});

it('spatial voice connects a reusable media source and releases the graph',async()=>{
  const connect=vi.fn(),disconnect=vi.fn(),close=vi.fn().mockResolvedValue(undefined);
  const param=()=>({value:0});
  const panner={connect,disconnect,positionX:param(),positionY:param(),positionZ:param()};
  const listener={positionX:param(),positionY:param(),positionZ:param(),forwardX:param(),forwardY:param(),forwardZ:param(),upX:param(),upY:param(),upZ:param()};
  class Context {
    destination={};listener=listener;state='running';createPanner=()=>panner;
    createMediaElementSource=()=>({connect,disconnect});resume=()=>Promise.resolve();close=close;
  }
  class AudioElement {src='';play=()=>Promise.resolve();pause=vi.fn();removeAttribute=vi.fn();load=vi.fn();}
  vi.stubGlobal('AudioContext',Context);vi.stubGlobal('Audio',AudioElement);
  const voice=new VoicePlayback();
  try{
    voice.enableSpatial();voice.unlock();
    voice.spatialPose({x:2,y:1,z:-1},{x:0,y:1.6,z:0},{x:0,y:0,z:-1},{x:0,y:1,z:0});
    expect(connect).toHaveBeenCalledTimes(2);expect(panner.positionX.value).toBe(2);expect(listener.positionY.value).toBe(1.6);
    voice.dispose();expect(disconnect).toHaveBeenCalledTimes(2);expect(close).toHaveBeenCalledOnce();
  }finally{vi.unstubAllGlobals();}
});

it('decodes OpenRouter chat audio as MP3 and routes it to the reusable audio element',async()=>{
  const audio={src:'',play:vi.fn().mockResolvedValue(undefined),pause:vi.fn(),load:vi.fn(),removeAttribute:vi.fn(),onended:null,onerror:null};
  vi.stubGlobal('Audio',function(){return audio;});
  const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:router-test');
  const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
  const status=vi.fn(),playback=new VoicePlayback(undefined,status);
  const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({choices:[{message:{audio:{data:'SUQzAQID'}}}]}));
  try{
    await playback.play({...defaultAIConfig('openrouter'),apiKey:KEY,ttsModel:'openai/gpt-audio-mini'},'Read this exactly.',{fetch});
    expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body=JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({model:'openai/gpt-audio-mini',modalities:['text','audio'],audio:{voice:'alloy',format:'mp3'},stream:false});
    expect(body.messages[0].content).toContain('verbatim');
    expect(body.messages[1]).toEqual({role:'user',content:'Read this exactly.'});
    const blob=create.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('audio/mpeg');
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([73,68,51,1,2,3]);
    expect(audio.src).toBe('blob:router-test');expect(audio.play).toHaveBeenCalledOnce();
    expect(status).toHaveBeenLastCalledWith({route:'provider',message:'Playing via provider voice.'});
  }finally{playback.dispose();create.mockRestore();revoke.mockRestore();vi.unstubAllGlobals();}
});

describe('voice-aware chat', () => {
  it('parses a camera action and rejects unknown actions', () => {
    const plan = createEmptyPlan();
    const reply = 'Aim at the wall and pinch to snap.';
    expect(parseAIResponse(JSON.stringify({ reply, action: 'openCamera' }), plan))
      .toEqual({ result: { reply, action: 'openCamera' } });
    expect(parseAIResponse(JSON.stringify({ reply, action: 'snapPhoto' }), plan)).toHaveProperty('error');
  });

  it('adds spoken-reply guidance and routes simple voice conversations to the optional model', async () => {
    const fast = normalizeAIConfig({ ...config, voiceModel: ' fast/chat ' });
    expect(fast.voiceModel).toBe('fast/chat');
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => model({ reply: 'Ready.' }));
    const input = { config: fast, plan: createEmptyPlan(), marks: [], selection: null, prompt: 'Hello!' };
    await aiService.ask({ ...input, voiceMode: true }, { fetch });
    await aiService.ask({ ...input, voiceMode: true, prompt: 'Paint this wall navy' }, { fetch });
    await aiService.ask(input, { fetch });
    await aiService.ask({ ...input, config, voiceMode: true }, { fetch });
    await aiService.ask({ ...input, voiceMode: true, prompt: 'What would be a good layout for a cozy family movie room?' }, { fetch });
    await aiService.ask({ ...input, voiceMode: true, prompt: 'Could you move the coffee table toward the couch?' }, { fetch });
    const photo = new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' });
    await aiService.ask({ ...input, voiceMode: true, photo }, { fetch });
    await aiService.ask({ ...input, voiceMode: true, activeProposal: { summary: 'Existing layout', changes: [] } }, { fetch });
    const calls = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(calls.map(call => call.model)).toEqual(['fast/chat', config.model, config.model, config.model, 'fast/chat', config.model, config.model, config.model]);
    const system = (m: { content: string | { text: string }[] }) => (typeof m.content === 'string' ? m.content : m.content[0]!.text);
    expect(system(calls[0].messages[0])).toMatch(/spoken aloud.*one or two short.*raw hex codes/);
    expect(system(calls[2].messages[0])).not.toContain('Voice mode:');
  });
});

it('routes simple pointed questions to the configured voice model and keeps edits and extra marks on the main model', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => model({reply:'OK'}));
  const point = { id:'here', kind:'point' as const, surface:'wall' as const, x:0, y:0, z:40 };
  const input = { config:{ ...config, voiceModel:'fast/chat' }, askHere:true, plan:createEmptyPlan(),
    marks:[point], selection:null, prompt:'What color would go well here?' };
  await aiService.ask(input,{fetch});
  await aiService.ask({...input,prompt:'Would you move this couch?'},{fetch});
  await aiService.ask({...input,marks:[point,{...point,id:'b'}]},{fetch});
  await aiService.ask({...input,askHere:false,voiceMode:true},{fetch});
  expect(fetch.mock.calls.map(([,init])=>JSON.parse(String(init?.body)).model))
    .toEqual(['fast/chat',config.model,config.model,config.model]);
});

it('sends a distinct subject and destination in the validated main-model request', async()=>{
  const fetch=vi.fn<typeof globalThis.fetch>().mockImplementation(async()=>model({reply:'Ready.'}));
  const plan=createEmptyPlan();
  const selection={kind:'fixture',id:'desk'};
  const mark={id:'there',kind:'point' as const,surface:'floor' as const,x:48,y:72,z:0};
  await aiService.ask({config:{...config,voiceModel:'fast/chat'},askHere:true,voiceMode:true,
    plan,selection,marks:[mark],destinationMarkId:mark.id,prompt:'Move it here.'},{fetch});
  const body=JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(body.model).toBe(config.model);
  const content=body.messages.at(-1).content;
  const context=JSON.parse(content.slice(content.indexOf('{'),content.lastIndexOf('}')+1));
  expect(context.destinationMarkId).toBe('there');
  expect(context.plan.selection).toEqual(selection);
  expect(context.plan.marks[0].point).toEqual([48,72,0]);
});
