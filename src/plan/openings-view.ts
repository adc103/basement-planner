import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  createSystem,
  DepthOccludable,
  DoubleSide,
  Mesh,
  MeshStandardMaterial,
  OcclusionShadersMode,
  VisibilityState,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { wallFootprints, type WallFootprint } from '../core/wallGeometry.js';
import { planSpaceEntity } from '../app/plan-space.js';
import { layerShown, selectedOf } from '../app/show-layers.js';
import { AppState, Display, Selection, tourView } from '../app-state-component.js';
import type { Opening, Plan } from '../core/plan.js';
import { INCH_M } from '../core/units.js';
import { swingAxes } from '../core/takeoff.js';
import { reducedMotion } from '../ui/motion-preference.js';
import { applyPhysicalUV, ProceduralMaterialCache } from './procedural-materials.js';
import { RENDER_ORDER, resolveDisplayStyle } from './surface-style.js';

/** Width of the frame seen from the front, and how far its trim stands off each face of the wall, inches. */
const FRAME_IN = 2;
const PROUD_IN = 0.4;

/** One box of a window: along the wall, up, across the wall, all in inches, from its middle. */
type Bar = { at: [number, number, number]; size: [number, number, number] };

/** The frame (and a bar down the middle of a wide one) round an opening `w` x `h`, for a wall `t` thick. */
export function windowBars(w: number, h: number, t: number): Bar[] {
  const deep = t + PROUD_IN * 2, f = Math.min(FRAME_IN, w / 6, h / 6), out: Bar[] = [
    { at: [0, h / 2 - f / 2, 0], size: [w, f, deep] },
    { at: [0, -h / 2 + f / 2, 0], size: [w, f, deep] },
    { at: [-w / 2 + f / 2, 0, 0], size: [f, h - f * 2, deep] },
    { at: [w / 2 - f / 2, 0, 0], size: [f, h - f * 2, deep] },
  ];
  if (w >= 44) out.push({ at: [0, 0, 0], size: [f * 0.75, h - f * 2, 1.6] });
  else if (h >= 44) out.push({ at: [0, 0, 0], size: [w - f * 2, f * 0.75, 1.6] });
  return out;
}

/** Door leaf thickness, the lining of its hole, and the trim on each face of the wall, inches. */
export const LEAF_IN = 1.375;
const LINING_IN = 0.75;
const TRIM_IN = 2.5;
const LEVER_UP = 36;

/** What stays put round a door: the lining of the hole, a stop for the leaf, and trim on both faces. From the middle of the threshold. */
export function doorFrameBars(w: number, h: number, t: number): Bar[] {
  const deep = t + PROUD_IN * 2, out: Bar[] = [];
  for (const side of [-1, 1]) out.push({ at: [side * (w / 2 - LINING_IN / 2), h / 2, 0], size: [LINING_IN, h, deep] });
  out.push({ at: [0, h - LINING_IN / 2, 0], size: [w - LINING_IN * 2, LINING_IN, deep] });
  for (const face of [-1, 1]) {
    const z = face * (t / 2 + PROUD_IN / 2 + 0.05), thick = PROUD_IN + 0.1;
    for (const side of [-1, 1]) out.push({ at: [side * (w / 2 + TRIM_IN / 2 - LINING_IN / 2), h / 2, z], size: [TRIM_IN, h, thick] });
    out.push({ at: [0, h + TRIM_IN / 2 - LINING_IN / 2, z], size: [w + TRIM_IN * 2 - LINING_IN, TRIM_IN, thick] });
  }
  return out;
}

/** The door itself, from its hinge edge at the floor: wood, its glass, and the lever on each side. */
export function doorLeafBars(w: number, h: number, look: Opening['look']): Record<'leaf' | 'inset' | 'glass' | 'lever', Bar[]> {
  const width = w - LINING_IN * 2 - 0.25, height = h - LINING_IN - 0.6, up = 0.5;
  const leaf: Bar[] = [], inset: Bar[] = [], glass: Bar[] = [], lever: Bar[] = [];
  const add = (x0: number, x1: number, z0: number, z1: number, thick: number, to = leaf) =>
    to.push({ at: [(x0 + x1) / 2, up + (z0 + z1) / 2, 0], size: [x1 - x0, z1 - z0, thick] });
  if (look === 'flat' || width < 14) add(0, width, 0, height, LEAF_IN);
  else {
    const stile = Math.min(4.5, width / 5), top = height - 4.5, bottom = 8, lock = look === 'glass' ? null : [34, 39.5];
    add(0, stile, 0, height, LEAF_IN);
    add(width - stile, width, 0, height, LEAF_IN);
    add(stile, width - stile, 0, bottom, LEAF_IN);
    add(stile, width - stile, top, height, LEAF_IN);
    if (lock && top > 50) {
      add(stile, width - stile, lock[0]!, lock[1]!, LEAF_IN);
      add(stile, width - stile, bottom, lock[0]!, 0.6, inset);
      add(stile, width - stile, lock[1]!, top, 0.6, inset);
    } else add(stile, width - stile, bottom, top, look === 'glass' ? 0.3 : 0.6, look === 'glass' ? glass : inset);
  }
  if (height > LEVER_UP + 6)
    for (const face of [-1, 1]) {
      const x = width - 2.6;
      lever.push({ at: [x, LEVER_UP, face * (LEAF_IN / 2 + 0.15)], size: [2, 2, 0.3] });
      lever.push({ at: [x, LEVER_UP, face * (LEAF_IN / 2 + 1)], size: [0.7, 0.7, 1.6] });
      lever.push({ at: [x - 1.8, LEVER_UP, face * (LEAF_IN / 2 + 1.8)], size: [4.4, 0.75, 0.5] });
    }
  return { leaf, inset, glass, lever };
}

/** Meters: a door in a planned wall opens as you come this near, and shuts once you are past the second. */
const OPEN_WITHIN = 1.7;
const SHUT_PAST = 2.2;
const AJAR = 0.2;
/** Seconds to swing a quarter turn. */
const SWING_S = 0.55;
interface Leaf {
  id: string;
  pivot: Group;
  /** The leaf's turn when shut, and how far opening turns it. */
  shut: number;
  turn: number;
  /** How far open, 0 to 1, and which way it is going. */
  open: number;
  wants: boolean;
  /** Kept open: a shut door would hide the scan its hole was cut to show. */
  held: boolean;
  middle: Vector3;
}

/**
 * Planned doors and windows, in their holes. Ones already in the real wall are left to the room. A door in a
 * planned wall opens for you as you walk up, which also shows what it swings into.
 */
export class OpeningsViewSystem extends createSystem({ app: { required: [AppState] } }) {
  private readonly frameMat = new MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6 });
  /** Set-back panels sit in the shade of the frame round them. */
  private readonly insetMat = new MeshStandardMaterial({ color: 0xdcd9d1, roughness: 0.6 });
  private readonly leverMat = new MeshStandardMaterial({ color: 0x34383a, roughness: 0.4, metalness: 0.4 });
  private readonly glassMat = new MeshStandardMaterial({ color: 0xbfdbe6, roughness: 0.08, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide });
  private readonly finishes = new ProceduralMaterialCache();
  /** Those in planned walls, and in real ones: each follows its own walls' View switch. */
  private readonly made: { entity: Entity; real: boolean }[] = [];
  private leaves: Leaf[] = [];
  private readonly head = new Vector3();
  private from?: Pick<Plan, 'openings' | 'walls' | 'nodes' | 'materials'>;

  init(): void {
    this.cleanupFuncs.push(() => {
      this.clear();
      this.finishes.dispose();
      for (const m of [this.frameMat, this.insetMat, this.leverMat, this.glassMat]) m.dispose();
    });
  }

  update(delta: number): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const plan = appContext().session.displayPlan;
    if (this.from?.openings !== plan.openings || this.from.walls !== plan.walls || this.from.nodes !== plan.nodes || this.from.materials !== plan.materials) {
      this.from = plan;
      this.build(plan);
    }
    const display = tourView(app) ? Display.Solid : app.getValue(AppState, 'display') ?? Display.Ghost;
    // Walls cut at waist height leave nothing for a door or window to sit in.
    const cut = resolveDisplayStyle(display, this.world.visibilityState.peek() !== VisibilityState.NonImmersive).cutawayHeight !== null;
    const planned = layerShown(app, 'planWalls');
    for (const { entity, real } of this.made)
      if (entity.object3D) entity.object3D.visible = real || (planned && !cut);
    this.swing(delta, selectedOf(app, Selection.Door));
  }

  private swing(delta: number, selected: string): void {
    if (!this.leaves.length) return;
    const space = planSpaceEntity(this.world as never).object3D;
    this.player.head.getWorldPosition(this.head);
    space?.worldToLocal(this.head);
    for (const leaf of this.leaves) {
      const away = Math.hypot(this.head.x - leaf.middle.x, this.head.z - leaf.middle.z);
      leaf.wants = leaf.held || away < (leaf.wants ? SHUT_PAST : OPEN_WITHIN);
      // Being changed: nearly shut, so its style shows and it is not in the way of its own panel, but enough to see which way it swings.
      const to = leaf.id === selected && !leaf.held ? AJAR : leaf.wants ? 1 : 0;
      if (leaf.open === to) continue;
      const step = reducedMotion() ? 1 : delta / SWING_S;
      leaf.open = to > leaf.open ? Math.min(to, leaf.open + step) : Math.max(to, leaf.open - step);
      this.pose(leaf);
    }
  }
  private pose(leaf: Leaf): void {
    const t = leaf.open;
    leaf.pivot.rotation.y = leaf.shut + leaf.turn * t * t * (3 - 2 * t);
  }

  private build(plan: Plan): void {
    const before = new Map(this.leaves.map((l) => [l.id, l]));
    this.clear();
    this.finishes.sync(plan.materials);
    const footprints = wallFootprints(plan);
    for (const real of [false, true]) {
      for (const o of plan.openings) {
        const wall = plan.walls.find((w) => w.id === o.wallId), fp = footprints.get(o.wallId);
        if (o.type === 'opening' || o.kind === 'existing' || !wall || wall.demolish || !fp || (wall.kind === 'existing') !== real) continue;
        const frame: number[] = [], glass: number[] = [];
        if (o.type === 'window') {
          for (const bar of windowBars(o.width, o.height, wall.thickness)) put(bar, fp, o, o.sill + o.height / 2, frame);
          put({ at: [0, 0, 0], size: [o.width - FRAME_IN, o.height - FRAME_IN, 0.3] }, fp, o, o.sill + o.height / 2, glass);
          this.add('OpeningFrames', frame, this.frameMat, real);
          this.add('WindowGlass', glass, this.glassMat, real);
          continue;
        }
        for (const bar of doorFrameBars(o.width, o.height, wall.thickness)) put(bar, fp, o, 0, frame);
        this.add('OpeningFrames', frame, this.frameMat, real);
        const { hinge, closed, open } = swingAxes(plan, wall, o);
        // It hangs at the face it opens toward, so it clears the trim when it turns.
        const out = wall.thickness / 2 - LEAF_IN / 2, inset = LINING_IN + 0.125;
        const pivot = new Group();
        pivot.name = 'Door:' + o.id;
        pivot.position.set((hinge.x + closed.x * inset + open.x * out) * INCH_M, 0, (hinge.y + closed.y * inset + open.y * out) * INCH_M);
        const { leaf, inset: panels, glass: panes, lever } = doorLeafBars(o.width, o.height, o.look);
        const chosen = o.materialId ? plan.materials[o.materialId] : undefined;
        // Boards run up a door, and are wide enough that it is made of one.
        const look = chosen && { ...chosen, rotationDeg: chosen.rotationDeg + 90, tileWidthIn: chosen.tileWidthIn >= 20 ? Math.max(48, chosen.tileWidthIn) : chosen.tileWidthIn };
        const part = (bars: Bar[], material: MeshStandardMaterial, finished = false) => {
          if (!bars.length) return;
          const at: number[] = [];
          for (const bar of bars) {
            const g = new BoxGeometry(...bar.size).toNonIndexed(), p = g.getAttribute('position');
            for (let i = 0; i < p.count; i++) at.push((p.getX(i) + bar.at[0]) * INCH_M, (p.getY(i) + bar.at[1]) * INCH_M, (p.getZ(i) + bar.at[2]) * INCH_M);
            g.dispose();
          }
          const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(at), 3));
          g.computeVertexNormals();
          if (finished && look) applyPhysicalUV(g, look, 'box');
          const mesh = new Mesh(g, material);
          mesh.renderOrder = RENDER_ORDER.fixture;
          pivot.add(mesh);
        };
        part(leaf, look ? this.finishes.get(o.materialId!, chosen!, 'door') : this.frameMat, true);
        part(panels, look ? this.finishes.get(o.materialId!, chosen!, 'inset', { color: 0xdedede }) : this.insetMat, true);
        part(panes, this.glassMat);
        part(lever, this.leverMat);
        const shut = -Math.atan2(closed.y, closed.x), was = before.get(o.id);
        const made: Leaf = {
          id: o.id, pivot, shut, turn: -Math.sign(closed.x * open.y - closed.y * open.x) * (Math.PI / 2),
          open: real ? 1 : was?.open ?? 0, wants: was?.wants ?? false, held: real,
          middle: new Vector3((hinge.x + (closed.x * o.width) / 2) * INCH_M, 0, (hinge.y + (closed.y * o.width) / 2) * INCH_M),
        };
        this.leaves.push(made);
        this.pose(made);
        this.own(pivot, real);
      }
    }
  }

  private add(name: string, positions: number[], material: MeshStandardMaterial, real: boolean): void {
    if (!positions.length) return;
    const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    g.computeVertexNormals();
    const mesh = new Mesh(g, material);
    // Each stands at its own place: soft-edged ones draw by how far their origin is, and one shared
    // origin by your feet put every window in front of an open panel.
    g.computeBoundingBox();
    g.boundingBox!.getCenter(mesh.position);
    g.translate(-mesh.position.x, -mesh.position.y, -mesh.position.z);
    mesh.name = name;
    mesh.renderOrder = RENDER_ORDER.fixture;
    this.own(mesh, real);
  }
  private own(object: Mesh | Group, real: boolean): void {
    const entity = this.world.createTransformEntity(object, { parent: planSpaceEntity(this.world as never) });
    // In a real wall these sit inside its thickness, where the headset sees the wall itself in front of them.
    if (!real) entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
    this.made.push({ entity, real });
  }

  private clear(): void {
    for (const { entity } of this.made) {
      const object = entity.object3D;
      if (entity.hasComponent(DepthOccludable)) entity.removeComponent(DepthOccludable);
      entity.dispose({ disposeResources: false });
      object?.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose(); });
    }
    this.made.length = 0;
    this.leaves = [];
  }
}

/** Add one box of an opening's frame to a mesh in plan space. */
function put(bar: Bar, fp: WallFootprint, o: Opening, up: number, out: number[]): void {
  const cx = fp.a.x + fp.dir.x * o.offset, cy = fp.a.y + fp.dir.y * o.offset;
  const g = new BoxGeometry(...bar.size).toNonIndexed(), p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const along = p.getX(i) + bar.at[0], across = p.getZ(i) + bar.at[2];
    // Plan x, y are the room's x, z; the wall's left normal points the other way from the box's front.
    out.push((cx + fp.dir.x * along - fp.normal.x * across) * INCH_M, (up + bar.at[1] + p.getY(i)) * INCH_M, (cy + fp.dir.y * along - fp.normal.y * across) * INCH_M);
  }
  g.dispose();
}
