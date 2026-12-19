import {distance} from './photo-measure.js';
import type {Anchor} from './aiSpatial.js';
export function consensusPoints(a:Anchor[],b?:Anchor[]){
  if(!b)return a;
  return a.map((p,i)=>{
    const q=b[i],j=(i+1)%a.length,len=distance(p,a[j]);
    if(distance(p,q)>4||Math.abs(len-distance(q,b[j]))>Math.max(.75,len*.04))
      throw Error('Uncertain lens alignment. Use the paired guide.');
    return {x:(p.x+q.x)/2,y:(p.y+q.y)/2,z:(p.z+q.z)/2};
  });
}
