import type { AIDetectedObject } from './aiContext.js';
import { boxFootprint } from './fixtures.js';
import { coveredByHiddenRegion, fixtureHiddenInDesign } from './hidden-regions.js';
import type { Plan } from './plan.js';
import { observedFixture } from './scene-fusion.js';

/** The editable instance wins if a remembered item has the same physical ID. */
export function roomFurniture(plan: Plan) {
  const registered = new Set(plan.fixtures.map(fixture => fixture.id));
  return [...plan.fixtures, ...(plan.roomMemory?.objects ?? []).filter(item => !registered.has(item.id))];
}

export function visibleFurniture(plan: Plan, furniture = roomFurniture(plan)) {
  return furniture.filter(fixture => fixture.kind !== 'real' || !fixtureHiddenInDesign(plan, fixture.id));
}

/** Live scan boxes are supplementary. A linked observation uses the corrected plan box. */
export function unmodeledFurniture(plan: Plan, detected: readonly AIDetectedObject[], furniture = roomFurniture(plan)) {
  return detected.flatMap((object, index) => {
    if (object.sameFloorAsViewer === false || object.size[2] < 2 || observedFixture(furniture, object) ||
        plan.hiddenRegions.some(region => coveredByHiddenRegion(region, object.center, object.size, object.footprint))) return [];
    const [x, y, centerZ] = object.center, [width, depth, height] = object.size;
    const z = centerZ - height / 2 - (object.floorIn ?? 0);
    return [{ kind: 'scan' as const, id: object.id ?? `scan-${index}`, name: object.label, z, top: z + height,
      poly: object.footprint ?? boxFootprint({ x, y }, width, depth, object.yaw ?? 0) }];
  });
}
