import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  createSystem,
  DepthOccludable,
  DoubleSide,
  Mesh,
  MeshStandardMaterial,
  OcclusionShadersMode,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { planSpaceEntity } from '../app/plan-space.js';
import { layerShown } from '../app/show-layers.js';
import { AppState, Display, tourView } from '../app-state-component.js';
import { wallFootprints } from '../core/wallGeometry.js';
import type { Plan } from '../core/plan.js';
import { INCH_M } from '../core/units.js';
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

/** Planned windows: a frame and glass in their hole in the wall. Windows already in the real wall are left to the room. */
export class WindowViewSystem extends createSystem({ app: { required: [AppState] } }) {
  private readonly frameMat = new MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.6 });
  private readonly glassMat = new MeshStandardMaterial({ color: 0xbfdbe6, roughness: 0.08, transparent: true, opacity: 0.2, depthWrite: false, side: DoubleSide });
  /** Windows in planned walls, and in real ones: each follows its own walls' View switch. */
  private readonly made: { entity: Entity; real: boolean }[] = [];
  private from?: Pick<Plan, 'openings' | 'walls' | 'nodes'>;

  init(): void {
    this.cleanupFuncs.push(() => {
      this.clear();
      this.frameMat.dispose();
      this.glassMat.dispose();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const plan = appContext().session.displayPlan;
    if (this.from?.openings !== plan.openings || this.from.walls !== plan.walls || this.from.nodes !== plan.nodes) {
      this.from = plan;
      this.build(plan);
    }
    const display = tourView(app) ? Display.Solid : app.getValue(AppState, 'display') ?? Display.Ghost;
    // Walls cut at waist height leave nothing for a window to sit in.
    const cut = resolveDisplayStyle(display, this.world.visibilityState.peek() !== VisibilityState.NonImmersive).cutawayHeight !== null;
    const planned = layerShown(app, 'planWalls');
    for (const { entity, real } of this.made)
      if (entity.object3D) entity.object3D.visible = real || (planned && !cut);
  }

  private build(plan: Plan): void {
    this.clear();
    const footprints = wallFootprints(plan);
    for (const real of [false, true]) {
      const frame: number[] = [], glass: number[] = [];
      for (const o of plan.openings) {
        const wall = plan.walls.find((w) => w.id === o.wallId), fp = footprints.get(o.wallId);
        if (o.type !== 'window' || o.kind === 'existing' || !wall || wall.demolish || !fp || (wall.kind === 'existing') !== real) continue;
        const cx = fp.a.x + fp.dir.x * o.offset, cy = fp.a.y + fp.dir.y * o.offset, up = o.sill + o.height / 2;
        const put = (bar: Bar, out: number[]) => {
          const g = new BoxGeometry(...bar.size).toNonIndexed(), p = g.getAttribute('position');
          for (let i = 0; i < p.count; i++) {
            const along = p.getX(i) + bar.at[0], across = p.getZ(i) + bar.at[2];
            // Plan x, y are the room's x, z; the wall's left normal points the other way from the box's front.
            out.push((cx + fp.dir.x * along - fp.normal.x * across) * INCH_M, (up + bar.at[1] + p.getY(i)) * INCH_M, (cy + fp.dir.y * along - fp.normal.y * across) * INCH_M);
          }
          g.dispose();
        };
        for (const bar of windowBars(o.width, o.height, wall.thickness)) put(bar, frame);
        put({ at: [0, 0, 0], size: [o.width - FRAME_IN, o.height - FRAME_IN, 0.3] }, glass);
      }
      this.add('WindowFrames', frame, this.frameMat, real);
      this.add('WindowGlass', glass, this.glassMat, real);
    }
  }

  private add(name: string, positions: number[], material: MeshStandardMaterial, real: boolean): void {
    if (!positions.length) return;
    const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    g.computeVertexNormals();
    const mesh = new Mesh(g, material);
    mesh.name = name;
    mesh.renderOrder = RENDER_ORDER.fixture;
    const entity = this.world.createTransformEntity(mesh, { parent: planSpaceEntity(this.world as never) });
    entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.MinMaxSoftOcclusion });
    this.made.push({ entity, real });
  }

  private clear(): void {
    for (const { entity } of this.made) {
      const mesh = entity.object3D;
      if (entity.hasComponent(DepthOccludable)) entity.removeComponent(DepthOccludable);
      entity.dispose({ disposeResources: false });
      if (mesh instanceof Mesh) mesh.geometry.dispose();
    }
    this.made.length = 0;
  }
}
