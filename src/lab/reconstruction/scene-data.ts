import { Matrix4, Vector3 } from '@iwsdk/core';
import type { Point, SceneSurface } from './room-map.js';
import type { RoomMesh } from './mesh-wall.js';

type NativePlane={planeSpace:XRSpace;polygon:Iterable<DOMPointReadOnly>;semanticLabel?:string;lastChangedTime?:number};
type NativeMesh={meshSpace:XRSpace;vertices:Float32Array;indices?:Uint32Array;semanticLabel?:string;lastChangedTime?:number};
type SceneFrame=XRFrame&{detectedPlanes?:Iterable<NativePlane>;detectedMeshes?:Iterable<NativeMesh>};
export interface SceneData {planes:SceneSurface[];meshCount:number;mesh:Point[];meshes:RoomMesh[];omitted:number}
export const emptyScene=():SceneData=>({planes:[],meshCount:0,mesh:[],meshes:[],omitted:0});
/** Keep native triangle indices and all available vertices, in the same
 * anchored room coordinates as depth/RGB. No topology inferred from points. */
export class SceneReader {
  private readonly matrix=new Matrix4();
  private readonly p=new Vector3();
  private readonly ids=new WeakMap<object,number>();
  private next=1;
  private signature='';
  private previous=emptyScene();
  private id(o:object){let n=this.ids.get(o);if(!n){n=this.next++;this.ids.set(o,n);}return n;}
  reset(){this.signature='';this.previous=emptyScene();}
  read(frame:XRFrame,base:XRReferenceSpace,roomFromBase:Matrix4):SceneData{
    const f=frame as SceneFrame,planes=[...(f.detectedPlanes??[])],meshes=[...(f.detectedMeshes??[])];
    const poses=new Map([...planes.map(p=>p.planeSpace),...meshes.map(m=>m.meshSpace)].map(space=>[space,frame.getPose(space,base)]));
    const valid=(space:XRSpace)=>{const p=poses.get(space);return !!p&&!p.emulatedPosition;};
    const signature=planes.map(p=>this.id(p)+':'+p.lastChangedTime+':'+valid(p.planeSpace)).join(',')+'|'+meshes.map(m=>this.id(m)+':'+m.lastChangedTime+':'+valid(m.meshSpace)).join(',');
    if(signature===this.signature)return this.previous;
    const data=emptyScene();
    data.meshCount=meshes.length;
    let bytes=0;
    for(const plane of planes){
      const pose=poses.get(plane.planeSpace);if(!pose||pose.emulatedPosition)continue;
      this.matrix.fromArray(pose.transform.matrix).premultiply(roomFromBase);
      const points:Point[]=[];
      for(const q of plane.polygon)points.push(this.p.set(q.x,q.y,q.z).applyMatrix4(this.matrix).toArray());
      if(points.length>=3)data.planes.push({label:String(plane.semanticLabel??'unknown').toLowerCase(),points});
    }
    for(const m of meshes){
      const pose=poses.get(m.meshSpace);if(!pose||pose.emulatedPosition){data.omitted++;continue;}
      if(!m.indices?.length||m.vertices.length%3||m.indices.length%3||
        bytes+m.vertices.byteLength+m.indices.byteLength>36*1024*1024){data.omitted++;continue;}
      const vertices=new Float32Array(m.vertices.length),indices=Uint32Array.from(m.indices);
      if(indices.some(i=>i>=vertices.length/3)){data.omitted++;continue;}
      this.matrix.fromArray(pose.transform.matrix).premultiply(roomFromBase);
      for(let i=0;i<vertices.length;i+=3)this.p.fromArray(m.vertices,i).applyMatrix4(this.matrix).toArray(vertices,i);
      bytes+=vertices.byteLength+indices.byteLength;
      data.meshes.push({label:String(m.semanticLabel??'unknown').toLowerCase(),vertices,indices,pose:Array.from(this.matrix.elements)});
      const step=3*Math.max(1,Math.ceil(vertices.length/3/2200));
      for(let i=0;i+2<vertices.length&&data.mesh.length<12000;i+=step)data.mesh.push([vertices[i],vertices[i+1],vertices[i+2]]);
    }
    // Availability is part of the signature, so missing poses can appear
    // later without copying the same available geometry every poll.
    this.signature=signature;
    this.previous=data;return data;
  }
}
