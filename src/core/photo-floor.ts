import {photoCamera} from './photo-path.js';
import {worldToPlan} from './alignment.js';
import {INCH_M} from './units.js';
import type {Frame} from './photo-measure.js';
import type {Anchor} from './aiSpatial.js';

// Nothing reaches below the floor. A face whose bottom edge lands under it was
// placed too far along the camera rays, so slide it back until it stands on the
// floor. Scaling about the camera keeps it on the same photo pixels.
export function standOnFloor(f:Frame,view:'photo'|'depth-guide',points:Anchor[]){
  const floor=f.floorIn,camera=view==='photo'&&!f.registered?photoCamera(f):f;
  if(floor===undefined||!camera||points.length<3)return;
  const [a,b]=points.map(p=>p.z).sort((x,y)=>x-y);
  const bottom=(a!+b!)/2,m=camera.pose;
  const eye={...worldToPlan(f.transform,{x:m[12]!,z:m[14]!}),z:m[13]!/INCH_M};
  const scale=(eye.z-floor)/(eye.z-bottom);
  // Small dips are measurement noise; a large one is something else.
  if(!(bottom<floor-1&&scale>.9))return;
  const round=(n:number)=>Math.round(n*100)/100;
  return points.map(p=>({x:round(eye.x+(p.x-eye.x)*scale),y:round(eye.y+(p.y-eye.y)*scale),z:round(eye.z+(p.z-eye.z)*scale)}));
}
