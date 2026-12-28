import { expect, it, vi } from 'vitest';
import { createAIClient, testConnection } from '../src/ai/client';
import { defaultAIConfig } from '../src/ai/config';
import { parseAIResponse } from '../src/ai/service';
import { createEmptyPlan } from '../src/core/plan';
import { addWallBetween } from '../src/core/ops';
import { PlanStore } from '../src/core/store';
import { applyProposal, ProposalReview } from '../src/core/proposal';
import { fitToBounds, validateCommands, validateGeometryBudget } from '../src/plan/model-sandbox';

const config = defaultAIConfig('custom');
const reply = () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });

it.each([429, 503])('retries HTTP %s exactly once using the same request', async status => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({}, { status })).mockImplementation(async () => reply());
  await expect(createAIClient(config,{fetch}).complete([{role:'user',content:'Test'}])).resolves.toBe('{"ok":true}');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1]?.[1]?.body).toEqual(fetch.mock.calls[0]?.[1]?.body);
});

it('gives provider connection tests a reasoning budget', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply());
  await testConnection(config, undefined, {fetch});
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).max_tokens).toBe(384);
});

it('lets turns that measure with code think fully, even on Quick', async () => {
  const sent=async (think: boolean) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => reply());
    const client = createAIClient({...config, provider:'openrouter', apiKey:'test'}, {fetch});
    await client.complete([{role:'user',content:'size it'}], undefined, 100, undefined, {definitions:[],calls:[],think});
    return JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).reasoning;
  };
  expect(await sent(true)).toBeUndefined();
  expect(await sent(false)).toEqual({effort:'low'});
});

it('patches and focuses a new opening and cutout through their temporary references', () => {
  const store = new PlanStore(createEmptyPlan());
  let wallId = '';
  store.edit('Existing wall', d => {
    wallId = addWallBetween(d, {x:0,y:0},{x:160,y:0},{kind:'existing',height:96,thickness:8})!;
  });
  const parsed = parseAIResponse(JSON.stringify({reply:'Here are the changes.', proposal:{summary:'Room updates', changes:[
    {kind:'addOpening', ref:'doorway', opening:{wallId, offset:45, width:24, height:28, sill:34, type:'window'}},
    {kind:'patchOpening',id:'doorway',patch:{type:'door',height:78,kind:'new'}},
    {kind:'addCutout',wallId,ref:'niche',points:[{u:90,v:12},{u:112,v:12},{u:112,v:24},{u:90,v:24}]},
    {kind:'patchCutout',id:'niche',patch:{color:'#123456'}},
  ]},focus:[{kind:'door',id:'doorway'},{kind:'cutout',id:'niche'},{kind:'wall',id:'unknown'}]}),store.plan);
  expect(parsed.result?.focus?.map(f => f.id)).toEqual(['doorway','niche']);
  const review = new ProposalReview();
  review.propose(store.plan, parsed.result?.proposal);
  expect(review.previewPlan?.openings[0]).toMatchObject({id:review.resolveReference('door','doorway'),type:'door',sill:0,height:78});
  expect(review.previewPlan?.cutouts[0]).toMatchObject({id:review.resolveReference('cutout','niche'),color:'#123456'});
  expect(review.editPreview(store.plan, d => { d.openings[0]!.height = 79; })).toBe(true);
  expect(review.outcome).toBe('edited');
  expect(review.apply(store)).toBe(true);
  expect(review.outcome).toBe('applied');
});

it('rejects above-floor doors and proposal offsets that cannot be honored', () => {
  const store = new PlanStore(createEmptyPlan());
  let wallId = '';
  store.edit('Wall', d => {
    wallId = addWallBetween(d,{x:0,y:0},{x:120,y:0},{height:96,thickness:8})!;
  });
  const opening = { wallId, type:'door', height:78, width:28, offset:30 };
  const parse = (patch: { offset?: number; sill?: number }) => parseAIResponse(JSON.stringify({
    reply:'Opening', proposal:{summary:'Add opening',changes:[{kind:'addOpening',opening:{...opening,...patch}}]},
  }),store.plan);
  expect(parse({sill:4}).error).toContain('zero sill');
  expect(parse({offset:1}).error).toContain('requested offset');
});

it('enforces the declared model volume after transforms', () => {
  const commands = validateCommands([{
    type:'box', args:[10,8,12], matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,6,1],
    mirrorX:false, style:{color:'#778899',finish:'matte'},
  }]);
  expect(() => validateGeometryBudget(commands,[10,8,12])).not.toThrow();
  expect(() => validateGeometryBudget(commands,[9,8,12])).toThrow('declared');
});

it('deletes a cutout created earlier in the same proposal using its temporary ref', () => {
  const store = new PlanStore(createEmptyPlan());
  let wallId = '';
  store.edit('Existing wall', d => {
    wallId = addWallBetween(d, {x:0,y:0},{x:160,y:0},{kind:'existing',height:96,thickness:8})!;
  });
  const before = store.plan;
  const after = applyProposal(before, {summary:'Create and remove a cutout',changes:[
    {kind:'addCutout',wallId,ref:'temporary-niche',points:[{u:90,v:12},{u:112,v:12},{u:112,v:24},{u:90,v:24}]},
    {kind:'deleteCutout',id:'temporary-niche'},
  ]});
  expect(after.cutouts).toHaveLength(0);
  expect(store.plan).toBe(before);
});

it('fits detail that reaches a little past the stated size, and refuses a model that is simply the wrong size', () => {
  const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const box = (w: number, d: number, h: number, x: number, y: number, z: number, mirrorX = false) =>
    ({ type: 'box', args: [w, d, h], matrix: at(x, y, z), style: { color: '#ffffff', finish: 'matte' }, mirrorX });
  const commands = validateCommands([box(40, 20, 30, 0, 0, 15), box(2, 2, 2, 20.5, -10.5, 14, true)]);
  const fitted = fitToBounds(commands, [40, 20, 30], validateGeometryBudget(commands));
  expect(() => validateGeometryBudget(fitted, [40, 20, 30])).not.toThrow();
  expect(fitToBounds(commands, [43, 23, 30], validateGeometryBudget(commands))).toBe(commands);
  // Only sitting too low is a move, not a squeeze.
  const low = validateCommands([box(10, 10, 10, 0, 0, 4)]);
  expect(validateGeometryBudget(fitToBounds(low, [10, 10, 10], validateGeometryBudget(low)))).toEqual({ min: [-5, -5, 0], max: [5, 5, 10] });
  expect(() => fitToBounds(commands, [20, 20, 30], validateGeometryBudget(commands))).toThrow(/43\.0 x 21\.5 x 30\.0 in/);
});
