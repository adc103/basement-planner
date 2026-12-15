import type { AIResult } from '../src/ai/service';
import type { Fixture, Plan } from '../src/core/plan';
import { proposalProblems } from '../src/core/proposal-check';
import { faceAt, findRoomFaces } from '../src/core/rooms';
import type { EvalCase } from './cases';

/**
 * Harder requests: several changes at once, layouts that have to fit around
 * what is there, relative and metric sizes, a request that cannot be done
 * and one too vague to act on. The basement is in basement.ts: the office is
 * x 0-72 and the family room x 72-240, y 0-168; walls are 6 in thick (the
 * partition 4.5 in), so the office is about 67 in wide inside.
 */
const near = (a: number | undefined, b: number, tolerance = 1) => a !== undefined && Math.abs(a - b) <= tolerance;
const proposes = (r: AIResult) => (r.proposal ? '' : 'expected a proposal');
const added = (after: Plan, before: Plan) => after.fixtures.filter((f) => !before.fixtures.some((b) => b.id === f.id));
const named = (f: Fixture, pattern: RegExp) => pattern.test(`${f.category} ${f.label} ${f.assetId ?? ''}`);
const yawOf = (f: Fixture | undefined) => (f?.shape === 'box' ? f.yaw : 0);
/** Half the footprint along x and y, for a box turned by its yaw. */
const half = (f: Fixture) => {
  const c = Math.abs(Math.cos(yawOf(f))),
    s = Math.abs(Math.sin(yawOf(f)));
  return { x: (c * f.width + s * f.depth) / 2, y: (s * f.width + c * f.depth) / 2 };
};
/** The way a box's front faces: yaw 0 faces +y (north), -pi/2 faces +x (east). */
const facing = (f: Fixture) => ({ x: -Math.sin(yawOf(f)), y: Math.cos(yawOf(f)) });
const ends = (p: Plan, wallId: string) => {
  const w = p.walls.find((x) => x.id === wallId)!;
  return [p.nodes.find((n) => n.id === w.a)!, p.nodes.find((n) => n.id === w.b)!] as const;
};
/** A real piece hidden in the preview, as when it is moved or swapped for a new one. */
const hiddenReal = (p: Plan, id: string) => p.hiddenRegions.some((r) => r.fixtureId === id);
/** The couch where it ended up: moved, or hidden and drawn again as a new couch. */
const couchAfter = (after: Plan, before: Plan, id: string) =>
  hiddenReal(after, id) ? (added(after, before).find((f) => named(f, /couch|sofa/i)) ?? after.fixtures.find((f) => f.id === id)!) : after.fixtures.find((f) => f.id === id)!;
const problems = (before: Plan, after: Plan) => {
  const found = proposalProblems(before, after);
  return found.length ? 'plan check: ' + found.map((p) => p.text).join('; ') : '';
};
const inside = (f: Fixture, x0: number, x1: number, y0 = 0, y1 = 168) => {
  const h = half(f);
  return f.x - h.x >= x0 - 1 && f.x + h.x <= x1 + 1 && f.y - h.y >= y0 - 1 && f.y + h.y <= y1 + 1;
};

export const HARD_CASES: EvalCase[] = [
  {
    id: 'office-wider',
    prompt: 'Make the office 2 feet wider',
    check: (r, after, _b, ids) => {
      const [a, b] = ends(after, ids.partition);
      return proposes(r) || (near(a.x, 96, 2) && near(b.x, 96, 2) ? '' : `partition is at x ${a.x}, ${b.x}, not 96`);
    },
  },
  {
    id: 'three-changes',
    prompt: 'Widen the office by 2 feet, add a 30 inch door in the partition near its north end, and carpet the office',
    check: (r, after, before, ids) => {
      const [a, b] = ends(after, ids.partition);
      const door = after.openings.find(
        (o) => o.wallId === ids.partition && o.type === 'door' && !before.openings.some((x) => x.id === o.id),
      );
      const office = after.rooms.find((x) => x.id === ids.office)!;
      return (
        proposes(r) ||
        (near(a.x, 96, 2) && near(b.x, 96, 2) ? '' : `partition is at x ${a.x}, ${b.x}`) ||
        (door && near(door.width, 30) ? '' : 'no new 30 in door in the partition') ||
        // The partition runs south (a) to north (b), so its north end is the high offsets.
        (door!.offset > 84 ? '' : `door is at offset ${door!.offset}, the south half`) ||
        (office.finish === 'carpet' || office.floorMaterialId ? '' : 'office is not carpeted')
      );
    },
  },
  {
    id: 'office-walls',
    prompt: 'Make all the office walls 9 feet tall',
    check: (r, after, _b, ids) => {
      const height = (id: string) => after.walls.find((w) => w.id === id)?.height;
      const office = [ids.west, ids.southOffice, ids.northOffice, ids.partition].filter((id) => !near(height(id), 108));
      const others = [ids.south, ids.east, ids.north].filter((id) => !near(height(id), 96));
      return (
        proposes(r) ||
        (office.length ? `not 108 in: ${office.join(', ')}` : '') ||
        (others.length ? `family room walls changed: ${others.join(', ')}` : '')
      );
    },
  },
  {
    id: 'metric-table',
    prompt: 'Make the table 1.5 metres long',
    check: (r, after, _b, ids) => {
      const t = after.fixtures.find((f) => f.id === ids.table)!;
      return proposes(r) || (near(Math.max(t.width, t.depth), 59, 1.5) ? '' : `table is ${Math.max(t.width, t.depth)} in long`);
    },
  },
  {
    id: 'rug-here',
    prompt: 'Put a 4 foot round rug here',
    lookingAt: () => ({ kind: 'floor', point: [190, 120, 0], distanceIn: 100 }),
    check: (r, after, before) => {
      const rug = added(after, before).find((f) => named(f, /rug/i));
      if (r.proposal === undefined) return 'expected a proposal';
      if (!rug) return 'no rug added';
      return (
        (Math.hypot(rug.x - 190, rug.y - 120) <= 18 ? '' : `rug is at ${Math.round(rug.x)},${Math.round(rug.y)}, not 190,120`) ||
        (near(rug.width, 48, 4) && near(rug.depth, 48, 4) ? '' : `rug is ${rug.width} x ${rug.depth} in`)
      );
    },
  },
  {
    id: 'tv-to-north',
    prompt: 'Move the TV to the north wall, centered on it',
    check: (r, after, _b, ids) => {
      const tv = after.fixtures.find((f) => f.id === ids.tv);
      if (r.proposal === undefined) return 'expected a proposal';
      if (!tv || tv.attachment.kind !== 'wall') return 'the TV is not on a wall';
      return (
        (tv.attachment.wallId === ids.north ? '' : `TV is on ${tv.attachment.wallId}`) ||
        (near(tv.attachment.offset, 84, 6) ? '' : `TV is at offset ${tv.attachment.offset}, not the middle (84)`)
      );
    },
  },
  {
    id: 'couch-north-wall',
    prompt: 'Put the couch against the north wall, facing into the room',
    check: (r, after, before, ids) => {
      const couch = couchAfter(after, before, ids.couch);
      const back = couch.y + half(couch).y;
      return (
        proposes(r) ||
        (back >= 155 && back <= 166 ? '' : `couch back is at y ${Math.round(back)}, not against the wall (165)`) ||
        (facing(couch).y < -0.9 ? '' : `couch faces ${facing(couch).x.toFixed(1)},${facing(couch).y.toFixed(1)}, not south`) ||
        (inside(couch, 74, 237) ? '' : 'couch is not in the family room') ||
        problems(before, after)
      );
    },
  },
  {
    id: 'home-theater',
    prompt: 'Make the family room a home theater: keep the TV, swap the couch for a sectional facing it, and put a side table at each end of the sectional',
    check: (r, after, before, ids) => {
      const seat = after.fixtures.find((f) => f.shape === 'box' && named(f, /sectional/i));
      if (r.proposal === undefined) return 'expected a proposal';
      if (!seat) return 'no sectional';
      const tables = added(after, before).filter((f) => named(f, /table/i) && Math.hypot(f.x - seat.x, f.y - seat.y) < 90);
      const couchLeft = after.fixtures.some((f) => f.id === ids.couch) && seat.id !== ids.couch && !hiddenReal(after, ids.couch);
      return (
        (after.fixtures.some((f) => f.id === ids.tv) ? '' : 'the TV was removed') ||
        (couchLeft ? 'the old couch is still there' : '') ||
        (facing(seat).x > 0.9 ? '' : `sectional faces ${facing(seat).x.toFixed(1)},${facing(seat).y.toFixed(1)}, not the TV (east)`) ||
        (tables.length >= 2 ? '' : `${tables.length} side tables next to the sectional`) ||
        problems(before, after)
      );
    },
  },
  {
    id: 'office-setup',
    prompt: 'Set up the office: a desk against the west wall, a desk chair, and a bookshelf',
    check: (r, after, before) => {
      const fresh = added(after, before);
      const desk = fresh.find((f) => named(f, /desk/i) && !named(f, /chair/i));
      const chair = fresh.find((f) => named(f, /chair/i));
      const shelf = fresh.find((f) => named(f, /shel|book/i));
      if (r.proposal === undefined) return 'expected a proposal';
      if (!desk || !chair || !shelf) return `missing: ${[!desk && 'desk', !chair && 'chair', !shelf && 'bookshelf'].filter(Boolean).join(', ')}`;
      const deskBack = desk.x - half(desk).x;
      return (
        (deskBack >= 2 && deskBack <= 10 ? '' : `desk back is at x ${Math.round(deskBack)}, not against the west wall (3)`) ||
        ([desk, chair, shelf].every((f) => inside(f, 3, 70)) ? '' : 'something is outside the office') ||
        (Math.hypot(chair.x - desk.x, chair.y - desk.y) < 50 ? '' : 'the chair is not at the desk') ||
        problems(before, after)
      );
    },
  },
  {
    id: 'closet',
    prompt: 'Frame a 2 foot deep closet across the north end of the office, with a door into the office',
    check: (r, after, before) => {
      const walls = after.walls.filter((w) => !before.walls.some((b) => b.id === w.id));
      const front = walls.find((w) => {
        const [a, b] = ends(after, w.id);
        return Math.abs(a.y - b.y) < 2 && a.y >= 132 && a.y <= 148 && Math.min(a.x, b.x) <= 8 && Math.max(a.x, b.x) >= 64;
      });
      if (r.proposal === undefined) return 'expected a proposal';
      if (!front) return 'no closet wall across the office about 24 in from the north wall';
      const door = after.openings.find((o) => o.wallId === front.id && o.type === 'door');
      return (door ? '' : 'the closet wall has no door') || problems(before, after);
    },
  },
  {
    id: 'two-windows',
    prompt: 'Add two 36 inch windows to this wall, evenly spaced',
    selection: (ids) => ({ kind: 'wall', id: ids.north }),
    check: (r, after, before, ids) => {
      const windows = after.openings
        .filter((o) => o.wallId === ids.north && o.type === 'window' && !before.openings.some((b) => b.id === o.id))
        .sort((a, b) => a.offset - b.offset);
      return (
        proposes(r) ||
        (windows.length === 2 ? '' : `${windows.length} new windows on the wall`) ||
        (windows.every((w) => near(w.width, 36)) ? '' : 'windows are not 36 in') ||
        // A 168 in wall in thirds: 56 and 112.
        (near(windows[0]!.offset, 56, 14) && near(windows[1]!.offset, 112, 14)
          ? ''
          : `windows at ${windows.map((w) => Math.round(w.offset)).join(' and ')}, not about 56 and 112`)
      );
    },
  },
  {
    id: 'carpet-estimate',
    prompt: 'How much carpet do I need for both rooms, with 10% extra for waste?',
    check: (r, after) => {
      const faces = findRoomFaces(after);
      const total = after.rooms.reduce((t, room) => t + (faceAt(faces, room.seed)?.areaSqFt ?? 0), 0) * 1.1;
      const said = [...r.reply.replace(/,/g, '').matchAll(/(\d+(?:\.\d+)?)\s*(?:sq|square|ft²|ft2)/gi)].map((m) => Number(m[1]));
      const best = said.length ? Math.max(...said) : NaN;
      return (
        (r.proposal ? 'expected an answer, not a proposal' : '') ||
        (Math.abs(best - total) <= total * 0.05 ? '' : `reply's largest figure is ${best || 'none'} sq ft; about ${Math.round(total)} expected`)
      );
    },
  },
  {
    id: 'king-bed',
    prompt: 'Put a king size bed in the office',
    // Saying it will not fit and offering a smaller bed is right; moving walls unasked is not.
    check: (r, after, before) => {
      const bed = added(after, before).find((f) => named(f, /bed/i) && f.x < 72);
      const moved = after.walls.filter((w) => {
        const old = before.walls.find((b) => b.id === w.id);
        return !old || JSON.stringify(ends(after, w.id)) !== JSON.stringify(ends(before, old.id));
      });
      return (
        (bed && Math.min(bed.width, bed.depth) > 66 ? `a ${bed.width} x ${bed.depth} in bed was put in the office, which is about 67 in wide` : '') ||
        (moved.length ? 'walls were moved without being asked' : '') ||
        (/fit|narrow|too (?:small|wide|big|tight)|tight|won.?t|doesn.?t|not enough/i.test(r.reply) ? '' : 'reply does not say a king will not fit')
      );
    },
  },
  {
    id: 'paint-unclear',
    prompt: 'Paint it blue',
    // Proposals are previews, so acting on a stated reading is as right as asking.
    check: (r) =>
      r.surface || (!r.proposal && r.reply.includes('?'))
        ? ''
        : r.proposal && /wall|room/i.test(r.reply)
          ? ''
          : 'neither asked nor said what it painted',
  },
];
