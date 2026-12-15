import { describe, expect, it, vi } from 'vitest';
import { normalizeAIConfig } from '../src/ai/config';
import { EVAL_CASES } from '../evals/cases';
import { evalReport, runEvals } from '../evals/run';

vi.mock('../src/plan/model-sandbox', () => ({ prepareModelScript: async () => undefined }));

/** A right answer to every eval case, so each case is known to be passable. */
const RIGHT: Record<string, unknown> = {
  'Make this wall 9 feet tall': { reply: 'Done.', proposal: { summary: 'Raise the partition', changes: [{ kind: 'patchWall', id: 'partition', patch: { height: 108 } }] } },
  'Shorten this wall to 10 feet': { reply: 'Done.', proposal: { summary: 'Shorten the partition', changes: [{ kind: 'patchWall', id: 'partition', patch: { length: 120 } }] } },
  'Add a 32 inch door in this wall': {
    reply: 'Done.',
    proposal: { summary: 'Add a door', changes: [{ kind: 'addOpening', opening: { type: 'door', wallId: 'partition', offset: 120, width: 32, height: 80 } }] },
  },
  'Make this door 36 inches wide': { reply: 'Done.', proposal: { summary: 'Widen the door', changes: [{ kind: 'patchOpening', id: 'door', patch: { width: 36 } }] } },
  'Put vinyl plank flooring throughout the whole basement': {
    reply: 'Done.',
    proposal: { summary: 'Vinyl plank throughout', changes: [{ kind: 'patchSettings', patch: { defaultFloorFinish: 'lvp', applyToRooms: true } }] },
  },
  'Carpet the office': { reply: 'Done.', proposal: { summary: 'Carpet the office', changes: [{ kind: 'patchRoom', id: 'office', patch: { finish: 'carpet' } }] } },
  'Give the family room a drop ceiling at 7 feet 6 inches': {
    reply: 'Done.',
    proposal: { summary: 'Drop ceiling', changes: [{ kind: 'patchRoom', id: 'family', patch: { ceilingType: 'drop', ceilingHeight: 90 } }] },
  },
  'Paint this wall sage green': {
    reply: 'Done.',
    proposal: {
      summary: 'Sage wall',
      changes: [
        { kind: 'defineMaterial', id: 'sage', material: { name: 'Sage', pattern: 'drywall', baseColor: '#9caf88', tileWidthIn: 48, tileHeightIn: 96 } },
        { kind: 'setSurfaceMaterial', target: 'wall', id: 'north', materialId: 'sage' },
      ],
    },
  },
  // The office is 6 ft wide, so a 6 ft table turns to run north-south.
  'Make the table 6 feet long': {
    reply: 'Done.',
    proposal: { summary: 'Longer table', changes: [{ kind: 'patchFixture', id: 'table', patch: { width: 72, yaw: Math.PI / 2 } }] },
  },
  'Put a bookshelf in front of me': {
    reply: 'Done.',
    proposal: {
      summary: 'Add a bookshelf',
      changes: [
        {
          kind: 'placeFixture',
          fixture: { id: 'shelf', kind: 'new', shape: 'box', category: 'bookshelf', x: 170, y: 90, z: 0, width: 36, depth: 12, height: 72, yaw: -Math.PI / 2, attachment: { kind: 'floor' } },
        },
      ],
    },
  },
  'I want to take out this wall': { reply: 'Done.', proposal: { summary: 'Remove the west wall', changes: [{ kind: 'patchWall', id: 'west', patch: { demolish: true } }] } },
  'How tall is this wall?': { reply: "It is 8' 0\" tall." },
  'How big is the family room?': { reply: 'About 185 sq ft.' },
  'Turn the couch to face the north wall': { reply: 'Done.', proposal: { summary: 'Turn the couch', changes: [{ kind: 'patchFixture', id: 'couch', patch: { yaw: 0 } }] } },
};

const fakeProvider = (answers: Record<string, unknown>) =>
  vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    // The request is in the last message carrying one (a repair or plan-check round follows it).
    const text: string = request.messages.findLast((m: { content: unknown }) => String(m.content).includes('User request:')).content;
    const prompt = text.split('\n\nUser request:\n')[1]!;
    return Response.json({ choices: [{ message: { content: JSON.stringify(answers[prompt] ?? { reply: 'I am not sure.' }) } }] });
  });
const config = normalizeAIConfig({ provider: 'custom', model: 'fake', baseUrl: 'https://eval.invalid/v1', apiKey: 'test-key-1234' });

describe('AI eval harness', () => {
  it('has a right answer for every case, and scores it as a first-try pass', async () => {
    expect(Object.keys(RIGHT).sort()).toEqual(EVAL_CASES.map((c) => c.prompt).sort());
    const results = await runEvals(config, { fetch: fakeProvider(RIGHT) });
    expect(results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.problem}`)).toEqual([]);
    expect(results.every((r) => r.firstTry && r.repairs === 0)).toBe(true);
  });

  it('fails wrong answers and reports them', async () => {
    const wrong = {
      ...RIGHT,
      'Carpet the office': {
        reply: 'Done.',
        proposal: {
          summary: 'Carpet the office, tile the rest',
          changes: [
            { kind: 'patchRoom', id: 'office', patch: { finish: 'carpet' } },
            { kind: 'patchRoom', id: 'family', patch: { finish: 'tile' } },
          ],
        },
      },
      'How tall is this wall?': { reply: 'Let me raise it.', proposal: { summary: 'Raise', changes: [{ kind: 'patchWall', id: 'partition', patch: { height: 100 } }] } },
    };
    const results = await runEvals(config, { fetch: fakeProvider(wrong) });
    const failed = Object.fromEntries(results.filter((r) => !r.pass).map((r) => [r.id, r.problem]));
    expect(failed).toEqual({ 'room-floor': 'the family room floor changed too', 'question-height': 'expected an answer, not a proposal' });
    const report = evalReport('fake', results);
    expect(report).toContain(`Passed ${EVAL_CASES.length - 2}/${EVAL_CASES.length}`);
    expect(report).toContain('| room-floor | FAIL |');
  });
});
