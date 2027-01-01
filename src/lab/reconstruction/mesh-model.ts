import type { DepthView } from '../depth-decode.js';
import type { SceneSurface } from './room-map.js';
import { MeshWallModel, type RoomMesh, type MeshSnapshot, type MeshWall } from './mesh-wall.js';

export interface MeshQuery {epoch:number;at:number;sceneId?:number}
export interface MeshRequest extends MeshQuery {frame?:DepthView;scene?:{meshes:RoomMesh[];planes:SceneSurface[]}}
export interface MeshResponse {epoch:number;at:number;accepted:boolean;ms:number;snapshot:MeshSnapshot}
export interface MeshTrace {request:MeshQuery;response:{accepted:boolean;frames:number;triangles:number;nativeTriangles:number;walls:MeshWall[];ms:number};applied:boolean}
export class MeshModel {
  private epoch=-1;
  private model=new MeshWallModel();
  private last:MeshSnapshot|null=null;
  run(request:MeshRequest):MeshResponse {
    const start=performance.now();
    if(request.epoch!==this.epoch){this.model.reset();this.last=null;this.epoch=request.epoch;}
    if(request.scene){this.model.setScene(request.scene.meshes,request.scene.planes);this.last=null;}
    const accepted=!!request.frame&&this.model.add(request.frame);
    if(accepted||!this.last)this.last=this.model.snapshot();
    return {epoch:request.epoch,at:request.at,accepted,ms:performance.now()-start,snapshot:this.last};
  }
}
/** Browser math libraries can differ by a few ULPs. Compare numeric geometry
 * to sub-micrometre precision, while preserving exact topology and labels. */
function geometryEqual(a:unknown,b:unknown):boolean{
  if(a===b)return true;
  if(typeof a==='number'&&typeof b==='number')return Math.abs(a-b)<=1e-7;
  if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((v,i)=>geometryEqual(v,b[i]));
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)||Array.isArray(b))return false;
  const x=a as Record<string,unknown>,y=b as Record<string,unknown>,keys=Object.keys(x);
  return keys.length===Object.keys(y).length&&keys.every(k=>Object.hasOwn(y,k)&&geometryEqual(x[k],y[k]));
}
export function meshDifference(a:MeshTrace['response'],b:MeshResponse){
  const {map,walls,triangles,nativeTriangles}=b.snapshot;
  // Deterministic geometry, not worker timing.
  return a.accepted!==b.accepted||a.frames!==map.frames||a.triangles!==triangles||a.nativeTriangles!==nativeTriangles||
    !geometryEqual(a.walls,walls);
}
