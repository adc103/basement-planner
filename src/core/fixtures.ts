import { EditBlocked } from './blocked.js';
import { FixtureSchema, MARKER_TYPES, type Fixture, type Marker, type Plan, type Soffit, type WallItem } from './plan.js';

const RECTANGLE = [{ x: -0.5, y: -0.5 }, { x: 0.5, y: -0.5 }, { x: 0.5, y: 0.5 }, { x: -0.5, y: 0.5 }];

export function fixtureFootprint(plan: Plan, f: Fixture) {
  let x = f.x, y = f.y, yaw = f.shape === 'box' ? f.yaw : 0;
  if (f.shape === 'rect') {
    const wall = plan.walls.find((w) => w.id === f.attachment.wallId);
    const a = plan.nodes.find((n) => n.id === wall?.a);
    const b = plan.nodes.find((n) => n.id === wall?.b);
    if (!wall || !a || !b) return [];
    yaw = Math.atan2(b.y - a.y, b.x - a.x);
    const face = (wall.thickness + f.depth) / 2 * f.attachment.side;
    x = a.x + f.attachment.offset * Math.cos(yaw) - face * Math.sin(yaw);
    y = a.y + f.attachment.offset * Math.sin(yaw) + face * Math.cos(yaw);
  }
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (f.shape === 'box' ? f.outline ?? RECTANGLE : RECTANGLE).map((p) => ({
    x: x + p.x * f.width * c - p.y * f.depth * s,
    y: y + p.x * f.width * s + p.y * f.depth * c,
  }));
}

export function fixtureTop(plan: Plan, f: Fixture): number {
  return f.shape === 'box' && f.toJoists && plan.settings.joistHeight !== null
    ? Math.max(f.z + 1, plan.settings.joistHeight) : f.z + f.height;
}

export function fixtureMarkers(plan: Plan): Marker[] {
  return plan.fixtures.flatMap((f) => f.shape === 'point' ? [{
    id: f.id, type: MARKER_TYPES.find((type) => type === f.category) ?? 'post',
    x: f.x, y: f.y, z: f.z, wallId: f.attachment.kind === 'wall' ? f.attachment.wallId : null,
    note: f.label, locked: f.locked,
  }] : []);
}

export function fixtureSoffits(plan: Plan): Soffit[] {
  return plan.fixtures.flatMap((f) => f.shape === 'box' && f.category === 'soffit' ? [{
    id: f.id, bottom: f.z, width: f.depth, a: null, b: null, poly: fixtureFootprint(plan, f), locked: f.locked,
  }] : []);
}

export function fixtureWallItems(plan: Plan): WallItem[] {
  return plan.fixtures.flatMap((f) => f.shape === 'rect' ? [{
    id: f.id, label: f.label, wallId: f.attachment.wallId, side: f.attachment.side, source: f.source,
    u0: f.attachment.offset - f.width / 2, u1: f.attachment.offset + f.width / 2, v0: f.z, v1: f.z + f.height,
  }] : []);
}

export function fixtureBoxes(plan: Plan) {
  return plan.fixtures.flatMap((f) => f.shape === 'box' && f.category !== 'soffit' ? [{
    ...f, poly: fixtureFootprint(plan, f), z0: f.z, z1: fixtureTop(plan, f),
  }] : []);
}

export function validateFixture(plan: Plan, input: unknown): Fixture {
  const f = FixtureSchema.parse(input);
  if (f.attachment.kind === 'wall') {
    const attachment = f.attachment;
    const wall = plan.walls.find((w) => w.id === attachment.wallId);
    const a = plan.nodes.find((n) => n.id === wall?.a);
    const b = plan.nodes.find((n) => n.id === wall?.b);
    if (!wall || !a || !b || wall.demolish) throw new EditBlocked('Choose a wall that is staying for this fixture.');
    if (f.shape === 'rect' && (attachment.offset - f.width / 2 < 0
      || attachment.offset + f.width / 2 > Math.hypot(b.x - a.x, b.y - a.y)
      || f.z < 0 || f.z + f.height > wall.height)) throw new EditBlocked('That rectangle does not fit on the wall.');
  }
  return f;
}
