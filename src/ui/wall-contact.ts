import { ROOM_COLOR } from './room-colors.js';
import { reducedMotion } from './motion-preference.js';
import {
  BufferAttribute, BufferGeometry, DepthOccludable, Mesh, MeshBasicMaterial,
  OcclusionShadersMode, type Entity, type World,
} from '@iwsdk/core';
import { planSpaceEntity } from '../app/plan-space.js';
import { ContactMotion, CONTACT_COUNT, MotionBudget } from '../core/contact-motion.js';
import type { Plan } from '../core/plan.js';
import type { WallPick } from '../core/pick.js';
import { nodeById } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import { RENDER_ORDER } from '../plan/surface-style.js';

const hexX = [1, 0.5, -0.5, -1, -0.5, 0.5];
const hexY = [0, 0.866, 0.866, 0, -0.866, -0.866];

/** One shared, front-facing mesh. No transparent bounding quad or extra
 * depth pass. Only the tiny hexagons themselves shade pixels. */
export class WallContact {
  private readonly motion = new ContactMotion();
  private readonly budget = new MotionBudget();
  private readonly xyz = new Float32Array(CONTACT_COUNT * 18);
  private readonly positions = new BufferAttribute(this.xyz, 3).setUsage(35048);
  private readonly geometry = new BufferGeometry();
  private readonly material = new MeshBasicMaterial({
    color: ROOM_COLOR.pick, opacity: 0.78, transparent: true, depthWrite: false, toneMapped: false,
  });
  private readonly mesh = new Mesh(this.geometry, this.material);
  private readonly entity: Entity;
  private side = 0;
  private dt = 0;
  private allowed = false;
  private submitted = false;

  constructor(world: World) {
    const indices = new Uint16Array(CONTACT_COUNT * 12);
    for (let i = 0; i < CONTACT_COUNT; i++) {
      const n = i * 6;
      for (let j = 0; j < 4; j++) {
        const k = i * 12 + j * 3;
        indices[k] = n;
        indices[k+1] = n+j+1;
        indices[k+2] = n+j+2;
      }
    }
    this.geometry.setIndex(new BufferAttribute(indices, 1));
    this.geometry.setAttribute('position', this.positions);
    this.mesh.name = 'WallContact';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.wallGuide;
    this.mesh.visible = false;
    this.entity = world.createTransformEntity(this.mesh, { parent: planSpaceEntity(world) });
    this.entity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
  }

  begin(dt: number, hz: number): void {
    this.submitted = false;
    this.dt = dt;
    this.allowed = !reducedMotion() && this.budget.step(dt, hz);
  }

  aim(plan: Plan, hit: WallPick, theta: number): void {
    if (!this.allowed || hit.wall.kind !== 'existing' || hit.wall.demolish ||
        hit.opening || hit.distance < 0.25 || hit.distance > 4) return;
    const a = nodeById(plan, hit.wall.a), b = nodeById(plan, hit.wall.b);
    if (!a || !b) return;
    const yaw = Math.atan2(b.y - a.y, b.x - a.x);
    const side = hit.normal.z * Math.cos(yaw + theta) - hit.normal.x * Math.sin(yaw + theta) >= 0 ? 1 : -1;
    if (this.side !== side) this.motion.reset();
    this.side = side;
    this.submitted = true;
    if (!this.motion.update(plan, hit, this.dt)) return;
    this.mesh.visible = this.motion.count > 0;
    if (!this.mesh.visible) return;
    const offset = side * (hit.wall.thickness * INCH_M / 2 + 0.008);
    this.mesh.position.set(a.x * INCH_M - Math.sin(yaw) * offset, 0, a.y * INCH_M + Math.cos(yaw) * offset);
    this.mesh.rotation.y = -yaw + (side < 0 ? Math.PI : 0);
    const dots = this.motion.dots;
    for (let i = 0; i < this.motion.count; i++) {
      const u = side * dots[i*3], v = dots[i*3+1], r = dots[i*3+2];
      for (let j = 0; j < 6; j++) {
        const k = i * 18 + j * 3;
        this.xyz[k] = (u + r * hexX[j]) * INCH_M;
        this.xyz[k+1] = (v + r * hexY[j]) * INCH_M;
      }
    }
    this.geometry.setDrawRange(0, this.motion.count * 12);
    this.positions.needsUpdate = true;
  }

  end(): void {
    if (this.submitted) return;
    this.hide();
  }

  hide(): void {
    if (!this.side) return;
    this.side = 0;
    this.mesh.visible = false;
    this.motion.reset();
  }

  dispose(): void {
    if (this.entity.hasComponent(DepthOccludable)) this.entity.removeComponent(DepthOccludable);
    this.entity.dispose({ disposeResources: false });
    this.geometry.dispose();
    this.material.dispose();
  }
}
