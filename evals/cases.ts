import type { AIResult } from '../src/ai/service';
import type { Plan } from '../src/core/plan';
import { faceAt, findRoomFaces } from '../src/core/rooms';
import type { evalBasement } from './basement';

type Ids = ReturnType<typeof evalBasement>['ids'];
export interface EvalCase {
  id: string;
  prompt: string;
  /** What is selected (or pointed at, with Ask here). */
  selection?: (ids: Ids) => { kind: string; id: string };
  /** What the user is looking at. */
  lookingAt?: (ids: Ids) => { kind: 'wall' | 'fixture' | 'floor'; id?: string; point: number[]; distanceIn: number };
  /** '' when the answer is right, else what is wrong. after is the plan with the proposal applied. */
  check: (result: AIResult, after: Plan, before: Plan, ids: Ids) => string;
}

const near = (a: number | undefined, b: number, tolerance = 1) => a !== undefined && Math.abs(a - b) <= tolerance;
const proposes = (r: AIResult) => (r.proposal ? '' : 'expected a proposal');
const noEdit = (r: AIResult) => (r.proposal ? 'expected an answer, not a proposal' : '');

/**
 * What a person might ask in their basement, with what a right answer
 * changes. Kept to outcomes, not to which operations the model chose.
 */
export const EVAL_CASES: EvalCase[] = [
  {
    id: 'wall-height',
    prompt: 'Make this wall 9 feet tall',
    selection: (ids) => ({ kind: 'wall', id: ids.partition }),
    check: (r, after, _b, ids) =>
      proposes(r) || (near(after.walls.find((w) => w.id === ids.partition)?.height, 108) ? '' : 'partition is not 108 in'),
  },
  {
    id: 'wall-length-pointed',
    prompt: 'Shorten this wall to 10 feet',
    lookingAt: (ids) => ({ kind: 'wall', id: ids.partition, point: [72, 80, 50], distanceIn: 100 }),
    check: (r, after, before, ids) => {
      const len = (p: Plan) => {
        const w = p.walls.find((x) => x.id === ids.partition)!;
        const a = p.nodes.find((n) => n.id === w.a)!,
          b = p.nodes.find((n) => n.id === w.b)!;
        return Math.hypot(b.x - a.x, b.y - a.y);
      };
      return proposes(r) || (near(len(after), 120, 2) && len(before) !== len(after) ? '' : `partition is ${len(after)} in`);
    },
  },
  {
    id: 'door',
    prompt: 'Add a 32 inch door in this wall',
    selection: (ids) => ({ kind: 'wall', id: ids.partition }),
    check: (r, after, before, ids) => {
      const added = after.openings.filter((o) => o.wallId === ids.partition && !before.openings.some((b) => b.id === o.id));
      return proposes(r) || (added.some((o) => o.type === 'door' && near(o.width, 32)) ? '' : 'no 32 in door on the partition');
    },
  },
  {
    id: 'widen-door',
    prompt: 'Make this door 36 inches wide',
    selection: (ids) => ({ kind: 'door', id: ids.door }),
    check: (r, after, _b, ids) =>
      proposes(r) || (near(after.openings.find((o) => o.id === ids.door)?.width, 36) ? '' : 'door is not 36 in'),
  },
  {
    id: 'floor-throughout',
    prompt: 'Put vinyl plank flooring throughout the whole basement',
    check: (r, after) =>
      proposes(r) ||
      (after.rooms.every((room) => room.finish === 'lvp' || !!room.floorMaterialId) ? '' : 'a room kept its old floor'),
  },
  {
    id: 'room-floor',
    prompt: 'Carpet the office',
    check: (r, after, _b, ids) => {
      const office = after.rooms.find((x) => x.id === ids.office)!;
      const family = after.rooms.find((x) => x.id === ids.family)!;
      return (
        proposes(r) ||
        (office.finish === 'carpet' || office.floorMaterialId ? '' : 'office is not carpeted') ||
        (family.finish === 'carpet' && !family.floorMaterialId ? '' : 'the family room floor changed too')
      );
    },
  },
  {
    id: 'drop-ceiling',
    prompt: 'Give the family room a drop ceiling at 7 feet 6 inches',
    check: (r, after, _b, ids) => {
      const room = after.rooms.find((x) => x.id === ids.family)!;
      return proposes(r) || (room.ceilingType === 'drop' && near(room.ceilingHeight ?? 0, 90) ? '' : 'no 90 in drop ceiling');
    },
  },
  {
    id: 'paint-color',
    prompt: 'Paint this wall sage green',
    selection: (ids) => ({ kind: 'wall', id: ids.north }),
    check: (r, after, _b, ids) => {
      const wall = after.walls.find((w) => w.id === ids.north)!;
      const color = wall.materialId ? after.materials[wall.materialId]?.baseColor : undefined;
      if (r.proposal === undefined) return 'expected a proposal';
      if (!color) return 'the wall has no custom finish';
      const [red, green, blue] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
      return green > red && green > blue ? '' : `${color} is not green`;
    },
  },
  {
    id: 'resize-table',
    prompt: 'Make the table 6 feet long',
    check: (r, after, _b, ids) =>
      proposes(r) ||
      (Math.max(after.fixtures.find((f) => f.id === ids.table)?.width ?? 0, after.fixtures.find((f) => f.id === ids.table)?.depth ?? 0) >= 71
        ? ''
        : 'table is not 72 in'),
  },
  {
    id: 'place-in-front',
    prompt: 'Put a bookshelf in front of me',
    check: (r, after, before) => {
      const added = after.fixtures.filter((f) => !before.fixtures.some((b) => b.id === f.id));
      const shelf = added.find((f) => /shel|book/i.test(f.category + ' ' + f.label));
      if (r.proposal === undefined) return 'expected a proposal';
      if (!shelf) return 'no bookshelf added';
      return Math.hypot(shelf.x - 170, shelf.y - 90) < 60 ? '' : `bookshelf is at ${Math.round(shelf.x)},${Math.round(shelf.y)}, not ahead`;
    },
  },
  {
    id: 'demolish',
    prompt: 'I want to take out this wall',
    selection: (ids) => ({ kind: 'wall', id: ids.west }),
    check: (r, after, _b, ids) => {
      const wall = after.walls.find((w) => w.id === ids.west);
      return proposes(r) || (!wall || wall.demolish ? '' : 'the west wall is still standing');
    },
  },
  {
    id: 'question-height',
    prompt: 'How tall is this wall?',
    selection: (ids) => ({ kind: 'wall', id: ids.partition }),
    check: (r) => noEdit(r) || (/8\s*(?:'|ft|feet)|96/.test(r.reply) ? '' : 'reply does not say 8 ft'),
  },
  {
    id: 'question-area',
    prompt: 'How big is the family room?',
    check: (r, after, _b, ids) => {
      const room = after.rooms.find((x) => x.id === ids.family)!;
      const area = faceAt(findRoomFaces(after), room.seed)!.areaSqFt;
      const said = Number(/(\d+(?:\.\d+)?)\s*(?:sq|square)/i.exec(r.reply.replace(/,/g, ''))?.[1]);
      return noEdit(r) || (Math.abs(said - area) <= area * 0.15 ? '' : `reply says ${said || 'no'} sq ft, room is ${Math.round(area)}`);
    },
  },
  {
    id: 'turn-couch',
    prompt: 'Turn the couch to face the north wall',
    check: (r, after, before, ids) => {
      const yaw = (p: Plan) => {
        const f = p.fixtures.find((x) => x.id === ids.couch);
        return f?.shape === 'box' ? f.yaw : NaN;
      };
      // Facing north (+y): its front (-y local) points +y at yaw 0.
      const turned = Math.abs(Math.atan2(Math.sin(yaw(after)), Math.cos(yaw(after)))) < 0.2;
      return proposes(r) || (turned && yaw(after) !== yaw(before) ? '' : `couch yaw is ${yaw(after).toFixed(2)}`);
    },
  },
];
