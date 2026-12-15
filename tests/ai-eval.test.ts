import { describe, expect, it, vi } from 'vitest';
import { normalizeAIConfig } from '../src/ai/config';
import { EVAL_CASES } from '../evals/cases';
import { HARD_CASES } from '../evals/hard-cases';
import { evalBasement } from '../evals/basement';
import { faceAt, findRoomFaces } from '../src/core/rooms';
import { evalReport, runEvals } from '../evals/run';

vi.mock('../src/plan/model-sandbox', () => ({ prepareModelScript: async () => undefined }));

/** A right answer to every eval case, so each case is known to be passable. */
const RIGHT: Record<string, unknown> = {
  'Make this wall 9 feet tall': { reply: 'Done.', proposal: { summary: 'Raise the partition', changes: [{ kind: 'patchWall', id: 'partition', patch: { height: 108 } }] } },
  'Shorten this wall to 10 feet': { reply: 'Done.', proposal: { summary: 'Shorten the partition', changes: [{ kind: 'patchWall', id: 'partition', patch: { length: 120 } }] } },
  'Add a 32 inch door in this wall': {
    reply: 'Done.',
    proposal: { summary: 'Add a door', changes: [{ kind: 'addOpening', opening: { type: 'door', wallId: 'partition', offset: 40, width: 32, height: 80 } }] },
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

const box = (id: string, category: string, x: number, y: number, width: number, depth: number, height: number, yaw = 0) => ({
  kind: 'placeFixture',
  fixture: { id, kind: 'new', shape: 'box', category, x, y, z: 0, width, depth, height, yaw, attachment: { kind: 'floor' } },
});
const carpet = (() => {
  const { plan } = evalBasement();
  const faces = findRoomFaces(plan);
  return Math.round(plan.rooms.reduce((t, r) => t + faceAt(faces, r.seed)!.areaSqFt, 0) * 1.1);
})();
/** A right answer to every hard case. */
const HARD_RIGHT: Record<string, unknown> = {
  'Make the office 2 feet wider': { reply: 'Done.', proposal: { summary: 'Wider office', changes: [{ kind: 'patchWall', id: 'partition', patch: { dx: 24 } }] } },
  'Widen the office by 2 feet, add a 30 inch door in the partition near its north end, and carpet the office': {
    reply: 'Done.',
    proposal: {
      summary: 'Wider carpeted office with a door',
      changes: [
        { kind: 'patchWall', id: 'partition', patch: { dx: 24 } },
        { kind: 'addOpening', opening: { type: 'door', wallId: 'partition', offset: 140, width: 30, height: 80 } },
        { kind: 'patchRoom', id: 'office', patch: { finish: 'carpet' } },
      ],
    },
  },
  'Make all the office walls 9 feet tall': {
    reply: 'Done.',
    proposal: {
      summary: 'Taller office walls',
      changes: ['west', 'south-office', 'north-office', 'partition'].map((id) => ({ kind: 'patchWall', id, patch: { height: 108 } })),
    },
  },
  'Make the table 1.5 metres long': { reply: 'Done.', proposal: { summary: 'Shorter table', changes: [{ kind: 'patchFixture', id: 'table', patch: { width: 59 } }] } },
  'Put a 4 foot round rug here': { reply: 'Done.', proposal: { summary: 'Rug', changes: [box('rug', 'rug', 190, 120, 48, 48, 0.5)] } },
  'Move the TV to the north wall, centered on it': {
    reply: 'Done.',
    proposal: { summary: 'Move the TV', changes: [{ kind: 'patchFixture', id: 'tv', patch: { attachment: { kind: 'wall', wallId: 'north', offset: 84, side: 1 } } }] },
  },
  'Put the couch against the north wall, facing into the room': {
    reply: 'Done.',
    proposal: { summary: 'Couch on the north wall', changes: [{ kind: 'patchFixture', id: 'couch', patch: { x: 156, y: 147, yaw: Math.PI } }] },
  },
  'Make the family room a home theater: keep the TV, swap the couch for a sectional facing it, and put a side table at each end of the sectional': {
    reply: 'Done.',
    proposal: {
      summary: 'Home theater',
      changes: [
        { kind: 'deleteFixture', id: 'couch' },
        box('sectional', 'sectional', 140, 100, 84, 36, 34, -Math.PI / 2),
        box('side-1', 'side table', 140, 48, 18, 18, 22),
        box('side-2', 'side table', 140, 152, 18, 18, 22),
      ],
    },
  },
  'Set up the office: a desk against the west wall, a desk chair, and a bookshelf': {
    reply: 'Done.',
    proposal: {
      summary: 'Office furniture',
      changes: [
        box('desk', 'desk', 15, 40, 48, 24, 30, Math.PI / 2),
        box('chair', 'desk chair', 38, 40, 20, 20, 40),
        box('shelf', 'bookshelf', 50, 9, 36, 12, 72),
      ],
    },
  },
  'Frame a 2 foot deep closet across the north end of the office, with a door into the office': {
    reply: 'Done.',
    proposal: {
      summary: 'Closet',
      changes: [
        { kind: 'addWall', ref: 'closet', a: { x: 0, y: 141 }, b: { x: 72, y: 141 }, height: 96, thickness: 4.5 },
        { kind: 'addOpening', opening: { type: 'door', wallId: 'closet', offset: 36, width: 24, height: 80 } },
        { kind: 'patchFixture', id: 'table', patch: { y: 60 } },
      ],
    },
  },
  'Add two 36 inch windows to this wall, evenly spaced': {
    reply: 'Done.',
    proposal: {
      summary: 'Two windows',
      changes: [56, 112].map((offset) => ({ kind: 'addOpening', opening: { type: 'window', wallId: 'north', offset, width: 36, height: 36, sill: 36 } })),
    },
  },
  'How much carpet do I need for both rooms, with 10% extra for waste?': { reply: `About ${carpet} sq ft.` },
  'Put a king size bed in the office': {
    reply: 'A king will not fit in the 67 in wide office, so this is a queen.',
    proposal: { summary: 'Queen bed', changes: [box('bed', 'queen bed', 36, 62, 60, 80, 24), { kind: 'patchFixture', id: 'table', patch: { y: 140 } }] },
  },
  'Paint it blue': { reply: 'Which wall should I paint?' },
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

  it('has a right answer for every hard case', async () => {
    expect(Object.keys(HARD_RIGHT).sort()).toEqual(HARD_CASES.map((c) => c.prompt).sort());
    const results = await runEvals(config, { fetch: fakeProvider(HARD_RIGHT) }, HARD_CASES);
    expect(results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.problem}`)).toEqual([]);
    expect(results.every((r) => r.firstTry && r.usage.calls === 1 && !r.usage.checkRounds)).toBe(true);
  });

  it('fails plausible wrong answers to hard cases', async () => {
    const closet = HARD_RIGHT['Frame a 2 foot deep closet across the north end of the office, with a door into the office'] as {
      proposal: { changes: unknown[] };
    };
    const wrong = {
      ...HARD_RIGHT,
      // Swung into the office instead of the closet, the door hits the table when the table stays put.
      'Frame a 2 foot deep closet across the north end of the office, with a door into the office': {
        reply: 'Done.',
        proposal: {
          summary: 'Closet',
          changes: [
            closet.proposal.changes[0],
            { kind: 'addOpening', opening: { type: 'door', wallId: 'closet', offset: 36, width: 24, height: 80, swing: 'right' } },
          ],
        },
      },
      'Put the couch against the north wall, facing into the room': {
        reply: 'Done.',
        proposal: { summary: 'Couch', changes: [{ kind: 'patchFixture', id: 'couch', patch: { x: 156, y: 147, yaw: 0 } }] },
      },
      'How much carpet do I need for both rooms, with 10% extra for waste?': { reply: `About ${Math.round(carpet / 1.1)} sq ft.` },
      'Put a king size bed in the office': { reply: 'Done.', proposal: { summary: 'Bed', changes: [box('bed', 'bed', 36, 84, 76, 80, 24)] } },
      'Paint it blue': { reply: 'Done.', proposal: { summary: 'Blue', changes: [{ kind: 'patchWall', id: 'north', patch: { height: 96 } }] } },
    };
    const results = await runEvals(config, { fetch: fakeProvider(wrong) }, HARD_CASES);
    expect(results.filter((r) => !r.pass).map((r) => r.id).sort()).toEqual(
      ['carpet-estimate', 'closet', 'couch-north-wall', 'king-bed', 'paint-unclear'],
    );
    expect(results.find((r) => r.id === 'closet')!.problem).toMatch(/^plan check:/);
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
