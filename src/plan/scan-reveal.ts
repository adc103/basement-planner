import {
  BufferAttribute, BufferGeometry, DepthOccludable, DoubleSide, Mesh,
  MeshBasicMaterial, OcclusionShadersMode, type Entity, type World,
} from '@iwsdk/core';
import { planSpaceEntity, roomState } from '../app/plan-space.js';
import { MotionBudget } from '../core/contact-motion.js';
import { importedFaces, sameWallGeometry, MAX_EDGES, REVEAL_SECONDS, RoomReveal } from '../core/room-reveal.js';
import type { ScanWall } from '../core/roomScan.js';
import type { Plan } from '../core/plan.js';
import { RENDER_ORDER } from './surface-style.js';

/** Temporary confirmation of an accepted Space Setup import. */
export class ScanReveal {
  private readonly wire = new RoomReveal();
  private readonly budget = new MotionBudget();
  private readonly position = new BufferAttribute(this.wire.positions, 3).setUsage(35048);
  private readonly color = new BufferAttribute(this.wire.colors, 4, true).setUsage(35048);
  private readonly geometry = new BufferGeometry();
  private readonly material = new MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide, toneMapped: false,
  });
  private readonly mesh = new Mesh(this.geometry, this.material);
  private readonly entity: Entity;
  private plan?: Plan;
  private epoch = 0;
  private elapsed = 0;
  private allowed = true;

  constructor(world: World) {
    const indices = new Uint16Array(MAX_EDGES*6);
    for (let i=0; i<MAX_EDGES; i++) {
      const j = i*6, p = i*4;
      indices[j] = indices[j+3] = p;
      indices[j+1] = p+1;
      indices[j+2] = indices[j+4] = p+2;
      indices[j+5] = p+3;
    }
    this.geometry.setIndex(new BufferAttribute(indices,1));
    this.geometry.setAttribute('position',this.position);
    this.geometry.setAttribute('color',this.color);
    this.geometry.setDrawRange(0,0);
    this.material.forceSinglePass = true;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'SpaceSetupReveal';
    this.mesh.renderOrder = RENDER_ORDER.scanGuide;
    this.entity = world.createTransformEntity(this.mesh, {parent:planSpaceEntity(world)});
    this.entity.addComponent(DepthOccludable, {mode:OcclusionShadersMode.HardOcclusion});
  }

  start(scan: ScanWall[], height: number, plan: Plan, imported: ReadonlyMap<string, number>): void {
    this.stop();
    if (!this.allowed || !this.wire.build(importedFaces(plan,scan,imported),height)) return;
    this.epoch = roomState.alignmentEpoch;
    this.plan = plan;
    this.elapsed = 0;
  }

  step(dt: number, hz: number, plan: Plan): void {
    this.allowed = this.budget.step(dt,hz);
    if (!this.plan) return;
    this.elapsed += dt;
    if (!this.allowed || this.elapsed >= REVEAL_SECONDS || !sameWallGeometry(this.plan,plan) ||
        !roomState.ready || this.epoch !== roomState.alignmentEpoch) return this.stop();
    const edges = this.wire.frame(this.elapsed);
    this.mesh.visible = edges > 0;
    if (!edges) return;
    this.position.needsUpdate = this.color.needsUpdate = true;
    this.geometry.setDrawRange(0,edges*6);
  }

  stop(): void {
    this.mesh.visible = false;
    this.plan = undefined;
  }

  dispose(): void {
    if (this.entity.hasComponent(DepthOccludable)) this.entity.removeComponent(DepthOccludable);
    this.entity.dispose({disposeResources:false});
    this.geometry.dispose();
    this.material.dispose();
  }
}
