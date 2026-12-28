import { describe, expect, it, vi } from 'vitest';
import { aiService } from '../src/ai/service';
import { normalizeAIConfig } from '../src/ai/config';
import { applyProposal, type Proposal } from '../src/core/proposal';
import { proposalProblems } from '../src/core/proposal-check';
import { createEmptyPlan, WallSchema, OpeningSchema, CutoutSchema, FixtureSchema, HiddenRegionSchema } from '../src/core/plan';
import { evalBasement, evalViewer } from '../evals/basement';

const box = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Proposal['changes'][number] => ({
  kind: 'placeFixture',
  fixture: FixtureSchema.parse({
    id,
    kind: 'new',
    shape: 'box',
    category: id,
    x,
    y,
    z: 0,
    width: 30,
    depth: 30,
    height: 30,
    yaw: 0,
    attachment: { kind: 'floor' },
    ...extra,
  }),
});
const check = (changes: Proposal['changes']) => {
  const { plan } = evalBasement();
  return proposalProblems(plan, applyProposal(plan, { summary: 'test', changes })).map((p) => p.text);
};

describe('proposal plan check', () => {
  it('finds new furniture overlapping old, but lets thin things lie under it', () => {
    expect(check([box('ottoman', 130, 84)])).toEqual(['The ottoman overlaps the couch.']);
    expect(check([box('rug', 130, 84, { width: 96, depth: 60, height: 0.5 })])).toEqual([]);
    expect(check([box('chair', 200, 130)])).toEqual([]);
  });
  it('lets furniture take the spot of a real piece hidden in the preview', () => {
    const hide = { kind: 'hideRealRegion', region: HiddenRegionSchema.parse({ id: 'h', label: 'Couch', x: 130, y: 84, z: 0, width: 84, depth: 36, height: 34, yaw: -Math.PI / 2, fixtureId: 'couch' }) } as const;
    expect(check([box('sectional', 130, 84)])).toEqual(['The sectional overlaps the couch.']);
    expect(check([hide, box('sectional', 130, 84)])).toEqual([]);
  });
  it('finds a new or moved door swinging into furniture that stays put', () => {
    const door = (offset: number, swing: 'left' | 'right' = 'left'): Proposal['changes'][number] => ({
      kind: 'addOpening',
      opening: { type: 'door', wallId: 'partition', offset, width: 32, height: 80, swing, sill: 0, hinge: 'a', kind: 'new', look: 'panel' },
    });
    // The office table is at y 105-135, west of the partition.
    expect(check([door(120)])).toEqual(["The door's swing hits the table."]);
    expect(check([door(120, 'right')])).toEqual([]);
    expect(check([door(40)])).toEqual([]);
    expect(check([{ kind: 'patchOpening', id: 'door', patch: { offset: 40 } }])).toEqual([]);
  });
  it('finds furniture through a wall and in a door swing', () => {
    expect(check([box('cabinet', 238, 130)])).toEqual(['The cabinet runs into a wall.']);
    // The south door is centred 156 in along the south wall and swings into the room.
    expect(check([box('crate', 150, 18)])).toContain("The crate blocks a door's swing.");
  });
  it('finds furniture on a real object the headset sees, unless that object is hidden', () => {
    const { plan } = evalBasement();
    const real = [
      {
        label: 'Table',
        center: [200, 130, 15] as [number, number, number],
        size: [40, 30, 30] as [number, number, number],
      },
    ];
    const add = { summary: 'test', changes: [box('chair', 200, 130)] };
    expect(proposalProblems(plan, applyProposal(plan, add), real)).toEqual([
      { text: 'The chair overlaps a real table in the room.', fixtureId: 'chair' },
    ]);
    const hidden = {
      ...add,
      changes: [
        ...add.changes,
        {
          kind: 'hideRealRegion' as const,
          region: HiddenRegionSchema.parse({
            id: 'h',
            label: 'Table',
            x: 200,
            y: 130,
            z: 0,
            width: 50,
            depth: 40,
            height: 36,
          }),
        },
      ],
    };
    expect(proposalProblems(plan, applyProposal(plan, hidden), real)).toEqual([]);
  });
  it('only reports what the proposal changed', () => {
    expect(check([{ kind: 'patchFixture', id: 'tv', patch: { label: 'Big TV' } }])).toEqual([]);
  });
});

describe('plan check round', () => {
  const config = normalizeAIConfig({
    provider: 'custom',
    model: 'fake',
    baseUrl: 'https://check.invalid/v1',
    apiKey: 'test-key-1234',
  });
  const reply = (proposal: Proposal) =>
    Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'Placed.', proposal }) } }] });
  const bad: Proposal = { summary: 'Ottoman', changes: [box('ottoman', 130, 84)] };
  const good: Proposal = { summary: 'Ottoman', changes: [box('ottoman', 200, 130)] };
  const ask = (fetch: typeof globalThis.fetch) =>
    aiService.ask(
      { config, plan: evalBasement().plan, marks: [], selection: null, prompt: 'Add an ottoman', viewer: evalViewer() },
      { fetch },
    );

  it('sends problems back once and takes the fix', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(reply(bad)).mockResolvedValueOnce(reply(good));
    const result = await ask(fetch);
    expect(result.proposal?.changes[0]).toMatchObject(good.changes[0]!);
    expect(result.warnings).toBeUndefined();
    const retry = JSON.parse(String(fetch.mock.calls[1]![1]?.body));
    expect(retry.messages.at(-1).content).toContain('The ottoman overlaps the couch.');
  });
  it('keeps a proposal the model stands by, with its warnings', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(reply(bad));
    const result = await ask(fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.proposal?.changes[0]).toMatchObject(bad.changes[0]!);
    expect(result.warnings).toEqual(['The ottoman overlaps the couch.']);
    expect(result.warningFixtures).toEqual(['ottoman']);
  });
  it('keeps the first proposal when the fix round fails', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(reply(bad))
      .mockRejectedValue(new TypeError('network down'));
    const result = await ask(fetch);
    expect(result.proposal?.changes[0]).toMatchObject(bad.changes[0]!);
    expect(result.warnings).toEqual(['The ottoman overlaps the couch.']);
  });
});

describe('wall openings in AI clearance checks', () => {
  function setup(kind: 'existing' | 'new' = 'existing') {
    const plan = createEmptyPlan();
    plan.nodes.push({id:'a',x:0,y:0},{id:'b',x:120,y:0});
    plan.walls.push(WallSchema.parse({id:'w',kind,a:'a',b:'b',height:96,thickness:6}));
    const hits = (extra: Record<string, number> = {}) => {
      const f = FixtureSchema.parse({id:'f',kind:'new',category:'desk',shape:'box',attachment:{kind:'floor'},
        x:60,y:0,z:0,width:24,depth:24,height:32,yaw:0,...extra});
      return proposalProblems(plan,{...plan,fixtures:[f]}).some(p=>p.text.includes('runs into a wall'));
    };
    return {plan,hits};
  }

  it.each(['existing','new'] as const)('checks the sides and header of a %s wall opening', kind => {
    const {plan,hits} = setup(kind);
    expect(hits()).toBe(true);
    plan.openings.push(OpeningSchema.parse({id:'o',wallId:'w',offset:60,width:36,height:80,type:'opening'}));
    expect(hits()).toBe(false);
    expect(hits({height:80})).toBe(false);
    expect(hits({height:81})).toBe(true);
    expect(hits({x:72})).toBe(true);
    expect(hits({width:60,depth:12,yaw:Math.PI/4})).toBe(false);
    expect(hits({width:60,depth:12,yaw:0})).toBe(true);
  });

  it('respects window sills and removed real walls', () => {
    const {plan,hits}=setup();
    plan.openings.push(OpeningSchema.parse({id:'o',wallId:'w',offset:60,width:36,height:40,sill:30,type:'window'}));
    expect(hits()).toBe(true);
    expect(hits({z:30})).toBe(false);
    expect(hits({z:29})).toBe(true);
    plan.walls[0].demolish=true;
    expect(hits()).toBe(false);
  });

  it('detects a narrow notch halfway up a cut and merges overlapping openings', () => {
    const {plan,hits}=setup();
    plan.cutouts.push(CutoutSchema.parse({id:'c',wallId:'w',points:[
      {u:30,v:0},{u:90,v:0},{u:90,v:15},{u:60,v:16},{u:90,v:17},{u:90,v:80},{u:30,v:80}
    ]}));
    expect(hits({height:12})).toBe(false);
    expect(hits()).toBe(true);
    plan.openings.push(OpeningSchema.parse({id:'o',wallId:'w',offset:74,width:32,height:30,type:'opening'}));
    expect(hits()).toBe(false);
  });
});
