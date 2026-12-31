import { Matrix4, Vector3 } from '@iwsdk/core';
import type { Point, SceneSurface } from './room-map.js';

type NativePlane={planeSpace:XRSpace;polygon:Iterable<DOMPointReadOnly>;semanticLabel?:string};
type NativeMesh={meshSpace:XRSpace;vertices:Float32Array;semanticLabel?:string};
type SceneFrame=XRFrame&{detectedPlanes?:Iterable<NativePlane>; detectedMeshes?:Iterable<NativeMesh>};
export interface SceneData {planes:SceneSurface[]; meshCount:number; mesh:Point[]}
/** Native scene geometry is a separate, potentially stale source. Snapshot it
 * in the same room coordinates and retain its provenance. */
export class SceneReader {
  private readonly matrix=new Matrix4();
  private readonly p=new Vector3();
  read(frame:XRFrame,base:XRReferenceSpace,roomFromBase:Matrix4):SceneData{
    const planes:SceneSurface[]=[], mesh:Point[]=[];
    let meshCount=0;
    const f=frame as SceneFrame;
    for(const plane of f.detectedPlanes??[]){
      const pose=frame.getPose(plane.planeSpace,base);if(!pose||pose.emulatedPosition)continue;
      this.matrix.fromArray(pose.transform.matrix).premultiply(roomFromBase);
      const points:Point[]=[];
      for(const q of plane.polygon)points.push(this.p.set(q.x,q.y,q.z).applyMatrix4(this.matrix).toArray());
      if(points.length>=3)planes.push({label:String(plane.semanticLabel??'unknown').toLowerCase(),points});
    }
    for(const m of f.detectedMeshes??[]){
      meshCount++;
      const pose=frame.getPose(m.meshSpace,base);
      if(!pose||pose.emulatedPosition||mesh.length>=12000)continue;
      this.matrix.fromArray(pose.transform.matrix).premultiply(roomFromBase);
      const vertices=m.vertices,step=3*Math.max(1,Math.ceil(vertices.length/3/2200));
      for(let i=0;i+2<vertices.length&&mesh.length<12000;i+=step)
        mesh.push(this.p.fromArray(vertices,i).applyMatrix4(this.matrix).toArray());
    }
    return {planes,meshCount,mesh};
  }
}
