import { describe, expect, it, vi } from 'vitest';
import { aiService } from '../src/ai/service';
import { normalizeAIConfig } from '../src/ai/config';
import { applyProposal, type Proposal } from '../src/core/proposal';
import { proposalProblems } from '../src/core/proposal-check';
import { FixtureSchema, HiddenRegionSchema } from '../src/core/plan';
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
