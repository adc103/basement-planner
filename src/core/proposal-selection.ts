import type { Plan } from './plan.js';
import type { Proposal } from './proposal.js';

type Change = Proposal['changes'][number];
/** Only typed references establish dependencies; arbitrary text never does. */
export function proposalDependencies(changes: readonly Change[]): number[][] {
  const creators = new Map<string, number>(),
    deps: number[][] = [];
  for (let index = 0; index < changes.length; index++) {
    const c = changes[index],
      required = new Set<number>();
    const use = (kind: string, id: string | null | undefined) => {
      if (id) {
        const i = creators.get(kind + ':' + id);
        if (i !== undefined) required.add(i);
      }
    };
    const create = (kind: string, id: string | undefined) => {
      if (id) creators.set(kind + ':' + id, index);
    };
    switch (c.kind) {
      case 'addWall':
        create('wall', c.ref);
        break;
      case 'addOpening':
        use('wall', c.opening.wallId);
        create('door', c.ref);
        break;
      case 'addCutout':
        use('wall', c.wallId);
        create('cutout', c.ref);
        break;
      case 'upsertRoom':
        use('room', c.id);
        create('room', c.ref);
        break;
      case 'defineMaterial':
        create('material', c.id);
        break;
      case 'defineModel':
        create('model', c.id);
        break;
      case 'placeFixture': {
        const f = c.fixture;
        use('model', f.assetId);
        use('material', f.materialId);
        if (f.attachment.kind === 'wall') use('wall', f.attachment.wallId);
        create('fixture', f.id);
        break;
      }
      case 'setSurfaceMaterial':
        use(c.target === 'room-floor' || c.target === 'room-ceiling' ? 'room' : c.target, c.id);
        use('material', c.materialId);
        break;
      case 'patchWall':
      case 'wallHeight':
      case 'markWallForRemoval':
      case 'setWallPaint':
      case 'moveWall':
      case 'setWallLength':
      case 'setWallThickness':
      case 'deleteWall':
        use('wall', c.id);
        break;
      case 'patchOpening':
      case 'moveOpening':
      case 'setOpeningWidth':
      case 'flipOpening':
      case 'deleteOpening':
        use('door', c.id);
        break;
      case 'patchCutout':
      case 'deleteCutout':
        use('cutout', c.id);
        break;
      case 'patchRoom':
      case 'floorFinish':
        use('room', c.id);
        break;
      case 'setCeiling':
        use('room', c.roomId);
        break;
      case 'updateFixture':
        use('fixture', c.id);
        use('model', c.assetId);
        use('material', c.materialId);
        break;
      case 'moveFixture':
        use('fixture', c.id);
        if (c.move.attachment?.kind === 'wall') use('wall', c.move.attachment.wallId);
        break;
      case 'patchFixture':
      case 'resizeFixture':
      case 'deleteFixture':
        use('fixture', c.id);
        break;
      case 'hideRealRegion':
        use('fixture', c.region.fixtureId);
        create('hidden-region', c.region.id);
        break;
      case 'restoreRealRegion':
        use('hidden-region', c.id);
        break;
    }
    deps.push([...required]);
  }
  return deps;
}

export function effectiveSelection(requested: readonly boolean[], deps: readonly number[][]): boolean[] {
  const result: boolean[] = [];
  result.push(...requested);
  // Room enclosure may depend on a wall added later in the same proposal.
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < result.length; i++)
      if (result[i] && !deps[i].every((d) => result[d])) {
        result[i] = false;
        changed = true;
      }
  }
  return result;
}
export function requestedSelection(
  requested: readonly boolean[],
  deps: readonly number[][],
  index: number,
  checked: boolean,
): boolean[] {
  if (!Number.isInteger(index) || index < 0 || index >= requested.length)
    throw Error('That proposal change is unavailable.');
  const next = requested.slice();
  const visited = new Set<number>();
  const include = (i: number) => {
    if (visited.has(i)) return;
    visited.add(i);
    next[i] = true;
    for (const d of deps[i]) include(d);
  };
  if (checked) include(index);
  else next[index] = false;
  return next;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const record = (a: unknown): a is Record<string, unknown> => !!a && typeof a === 'object' && !Array.isArray(a);
const entityList = (a: unknown[]): a is { id: string }[] => a.every((x) => record(x) && typeof x.id === 'string');
const conflict = () => {
  throw Error(
    'This selection conflicts with manual preview edits. Undo or refine those edits before changing this operation.',
  );
};

/** Reapply nonconflicting manual edits by entity ID, not array index. Never
 * silently overwrite a new operation or reintroduce a dropped dependency. */
function mergeValue(before: unknown, edited: unknown, next: unknown): unknown {
  if (same(before, edited)) return next;
  if (same(before, next) || same(edited, next)) return edited;
  if (
    Array.isArray(before) &&
    Array.isArray(edited) &&
    Array.isArray(next) &&
    entityList(before) &&
    entityList(edited) &&
    entityList(next)
  ) {
    const old = new Map(before.map((x) => [x.id, x])),
      manual = new Map(edited.map((x) => [x.id, x])),
      future = new Map(next.map((x) => [x.id, x]));
    const out = next.slice();
    for (const id of new Set([...old.keys(), ...manual.keys()])) {
      const b = old.get(id),
        e = manual.get(id),
        n = future.get(id);
      if (same(b, e)) continue;
      if (n === undefined && b !== undefined) conflict();
      const merged = mergeValue(b, e, n) as { id: string } | undefined;
      const i = out.findIndex((x) => x.id === id);
      if (merged === undefined) {
        if (i >= 0) out.splice(i, 1);
      } else if (i >= 0) out[i] = merged;
      else out.push(merged);
    }
    return out;
  }
  if (record(before) && record(edited) && record(next)) {
    const out = { ...next };
    for (const key of new Set([...Object.keys(before), ...Object.keys(edited)])) {
      if (key === 'updatedAt') continue;
      const b = before[key],
        e = edited[key],
        n = next[key];
      if (same(b, e)) continue;
      const v = mergeValue(b, e, n);
      if (v === undefined) delete out[key];
      else out[key] = v;
    }
    return out;
  }
  return conflict();
}
export function rebaseManualPreview(before: Plan, edited: Plan, next: Plan): Plan {
  return mergeValue(before, edited, next) as Plan;
}
