import type { RoomMesh } from './mesh-wall.js';
import type { SceneSurface } from './room-map.js';
export interface SceneCapture {
  id:number;at:number;epoch:number;meshCount:number;omitted:number;planes:SceneSurface[];
  meshes:{label:string;vertices:string;indices:string;pose?:number[];vertexCount:number;indexCount:number}[];
}
const bytes=(v:ArrayBufferView)=>new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
export function recordScene(id:number,at:number,epoch:number,meshes:RoomMesh[],planes:SceneSurface[],meshCount:number,omitted:number,files:Record<string,Uint8Array>):SceneCapture {
  return {id,at,epoch,meshCount,omitted,planes,meshes:meshes.map((m,i)=>{
    const base='mesh/'+id+'-'+i,vertices=base+'.vertices.bin',indices=base+'.indices.bin';
    files[vertices]=bytes(m.vertices);files[indices]=bytes(m.indices);
    return {label:m.label,vertices,indices,pose:m.pose,vertexCount:m.vertices.length/3,indexCount:m.indices.length};
  })};
}
export function restoreScene(scene:SceneCapture,files:Record<string,Uint8Array>){
  const meshes:RoomMesh[]=scene.meshes.map(meta=>{
    const v=files[meta.vertices],i=files[meta.indices];
    if(!v||!i||v.length!==meta.vertexCount*12||i.length!==meta.indexCount*4||meta.indexCount%3)throw Error('Missing or invalid scene mesh geometry');
    // ZIP entries are not necessarily aligned to 4-byte boundaries.
    const vertices=new Float32Array(v.slice().buffer),indices=new Uint32Array(i.slice().buffer);
    if(indices.some(index=>index>=meta.vertexCount))throw Error('Scene triangle index out of range');
    return {label:meta.label,vertices,indices,pose:meta.pose};
  });
  return {meshes,planes:scene.planes};
}
