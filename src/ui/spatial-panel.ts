import { createSystem, Euler, Quaternion, Vector3, type Object3D } from '@iwsdk/core';

const position = new Vector3(), viewer = new Vector3(), forward = new Vector3(), offset = new Vector3();
const rotation = new Quaternion(), yaw = new Euler(0, 0, 0, 'YXZ');
// The bottom-anchored left wrist dock is closer to the viewer than chat.
// Summon chat on the right to keep its composer and review controls reachable.
export const WORKSPACE_PLACEMENT = { distance: 0.92, elevation: 0.04, lateral: .42 };

function heading(head: Object3D): void {
  head.getWorldQuaternion(rotation);
  yaw.setFromQuaternion(rotation, 'YXZ');
  forward.set(-Math.sin(yaw.y), 0, -Math.cos(yaw.y));
}

/** Spawn upright in the viewer's current horizontal heading. */
export function placePanelInFront(object: Object3D, head: Object3D, placement: { distance: number; elevation: number; lateral?:number }): void {
  head.getWorldPosition(viewer);
  heading(head);
  position.copy(viewer).addScaledVector(forward, placement.distance);
  position.y += placement.elevation;
  if(placement.lateral) { offset.set(Math.cos(yaw.y),0,-Math.sin(yaw.y));position.addScaledVector(offset,placement.lateral); }
  object.position.copy(position);
  object.parent?.worldToLocal(object.position);
  viewer.y = position.y;
  object.lookAt(viewer);
}

/** Whether a panel is too far away or outside the horizontal viewing cone. */
export function isPanelOutOfRange(object: Object3D, head: Object3D, maxDist = 1.5, maxAngleDeg = 60): boolean {
  object.getWorldPosition(position);
  head.getWorldPosition(viewer);
  offset.subVectors(position, viewer);
  if (offset.lengthSq() > maxDist * maxDist) return true;
  heading(head);
  offset.y = 0;
  if (offset.lengthSq() < 0.0001) return false;
  return forward.dot(offset.normalize()) < Math.cos(maxAngleDeg * Math.PI / 180);
}

// Panel transforms keep their authored scale; only visible opening transitions
// animate. Closing is immediate for hit-testing and compositor safety.
export class FloatingPanelMotionSystem extends createSystem({}){
  private readonly panels:{object:Object3D;scale:Vector3;visible:boolean;elapsed:number}[]=[];
  init():void{
    for(const id of ['workspace','keyboard','settings','inspector','keypad','scan-panel','spatial-surface']){
      const object=this.world.getSceneEntity(id)?.object3D;
      if(object)this.panels.push({object,scale:object.scale.clone(),visible:object.visible,elapsed:.16});
    }
    this.cleanupFuncs.push(()=>{for(const p of this.panels)p.object.scale.copy(p.scale);this.panels.length=0;});
  }
  update(delta:number):void{
    for(const p of this.panels){
      if(p.object.visible!==p.visible){p.visible=p.object.visible;p.elapsed=p.visible?0:.16;p.object.scale.copy(p.scale);}
      if(!p.visible||p.elapsed>=.16)continue;
      p.elapsed=delta>0?Math.min(.16,p.elapsed+delta):.16;
      const t=1-p.elapsed/.16;
      p.object.scale.copy(p.scale).multiplyScalar(1-.06*t*t*t);
    }
  }
}
