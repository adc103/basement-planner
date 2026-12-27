import { worldToPlan, type PlanTransform } from './alignment.js';
import type { AIDetectedObject } from './aiContext.js';
import { dist } from './geom2d.js';
import type { Plan } from './plan.js';
import { centroid, pointInPolygon } from './poly.js';
import { fixtureCategory, type P3, type ScanPlane } from './roomScan.js';
import { INCH_M } from './units.js';

// Quest boxes may be Z-up even though the reference space is Y-up.
// Return local indices in width, depth, height order.
export function boxAxes(m: ArrayLike<number>): [number,number,number] {
  const vertical = [1,5,9].map(i => Math.abs(m[i])/Math.hypot(m[i-1],m[i],m[i+1]));
  const up = vertical.indexOf(Math.max(...vertical));
  return up===2 ? [0,1,2] : up===0 ? [1,2,0] : [0,2,1];
}

export interface ScanBox {
  label: string;
  top: P3[];
  bottom: P3[];
  paired?: boolean;
  inferred?: boolean;
}
const gap=(a:P3,b:P3)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const finite=(p:P3)=>Number.isFinite(p.x+p.y+p.z);
const flat=(p:P3[])=>p.length===4 && p.every(q=>finite(q)&&Math.abs(q.y-p[0].y)<.012);
function matches(a:P3[],b:P3[],epsilon=.0254) {
  return a.every(p=>b.some(q=>gap(p,q)<epsilon)) && b.every(p=>a.some(q=>gap(p,q)<epsilon));
}

// One-to-one matches only. A similarly sized box across the room, or a
// shelf beside a desk, must not inherit its label. Keep bare planes flat.
export function fuseScene(planes: ScanPlane[], boxes: ScanBox[]): ScanBox[] {
  const surfaces:ScanBox[]=[];
  for (const {label,points} of planes) {
    const category=fixtureCategory(label);
    if (!category || category==='wall art') continue;
    if (points.length>8) continue;
    const top=points.filter((p,i)=>!points.slice(0,i).some(q=>gap(p,q)<.002));
    if (!flat(top)) continue;
    const lengths=top.map((p,i)=>gap(p,top[(i+1)%4]));
    if (Math.min(...lengths)<.03 || Math.abs(lengths[0]-lengths[2])>.015 ||
        Math.abs(lengths[1]-lengths[3])>.015 || Math.abs(gap(top[0],top[2])-gap(top[1],top[3]))>.015) continue;
    if (!surfaces.some(s=>s.label===category&&matches(s.top,top,.005)))
      surfaces.push({label:category,top,bottom:[]});
  }
  const unique: ScanBox[]=[];
  for (const box of boxes) {
    if (!flat(box.top)||!flat(box.bottom)||box.top[0].y<=box.bottom[0].y) continue;
    const same=unique.find(b=>matches(b.top,box.top,.005)&&matches(b.bottom,box.bottom,.005));
    if (!same) unique.push({...box});
    else if (!same.label) same.label=box.label;
    else if (box.label && same.label!==box.label) same.label='object';
  }
  const candidates=unique.map(b=>surfaces.filter(s=>matches(b.top,s.top)));
  const result:ScanBox[]=[];
  unique.forEach((box,i)=>{
    const [s]=candidates[i];
    const pair=s && candidates[i].length===1 && candidates.filter(list=>list.includes(s)).length===1;
    if (pair && (!box.label || box.label===s.label)) {
      // Keep the original oriented mesh bounds for alignment and scan keys.
      result.push({...box,label:s.label,paired:true,inferred:!box.label});
    } else if (box.label) result.push(box);
  });
  return result.concat(surfaces.filter(s=>!candidates.some(list=>list.includes(s))));
}

// An imported box already participates in collision checks. Require a unique
// physical match, including yaw, before linking the scan to the plan.
export function importedFixture(plan:Plan,o:AIDetectedObject) {
  return observedFixture(plan.fixtures,o);
}

export function observedFixture(fixtures:Plan['fixtures'],o:AIDetectedObject) {
  if (!o.footprint || !o.size[2]) return;
  // Imports measure from the scan floor and clip below-floor bounds.
  // Keep physical observations in XR space for the pointer and camera.
  const base=Math.max(0,o.center[2]-o.size[2]/2-(o.floorIn??0));
  const top=o.center[2]+o.size[2]/2-(o.floorIn??0);
  const found=fixtures.filter(item=>{
    if (item.kind!=='real'||item.shape!=='box'||(!item.scanKey && item.source!=='scan')) return false;
    const f=item.observation??item;
    if (f.category!==o.label||
        Math.abs(f.z-base)>1 || Math.abs(f.z+f.height-top)>1) return false;
    const c=Math.cos(f.yaw),s=Math.sin(f.yaw);
    return o.footprint!.every(p=>{
      const x=p.x-f.x,y=p.y-f.y;
      return Math.abs(Math.abs(c*x+s*y)-f.width/2)<1 && Math.abs(Math.abs(c*y-s*x)-f.depth/2)<1;
    });
  });
  return found.length===1?found[0]:undefined;
}

export function describeScene(planes: ScanPlane[], boxes: ScanBox[], t:PlanTransform, viewer?:number[]): AIDetectedObject[] {
  const floors=planes.filter(p=>p.label==='floor' && p.points.length>=3 && p.points.every(finite))
    .map(p=>({poly:p.points.map(q=>worldToPlan(t,q)),height:p.points.reduce((sum,q)=>sum+q.y,0)/p.points.length/INCH_M}));
  const result:AIDetectedObject[]=[];
  for (const box of fuseScene(planes,boxes)) {
    const footprint=box.top.map(p=>worldToPlan(t,p)), c=centroid(footprint);
    const [a,b,d]=footprint;
    const top=box.top.reduce((sum,p)=>sum+p.y,0)/4/INCH_M;
    const base=box.bottom.length ? box.bottom.reduce((sum,p)=>sum+p.y,0)/4/INCH_M : top;
    const size:[number,number,number]=[dist(a,b),dist(b,d),top-base];
    if (!(Math.min(...size.slice(0,2))>0 && Number.isFinite(c.x+c.y+top+base+size[0]+size[1]))) continue;
    const rooms=floors.filter(f=>pointInPolygon(c,f.poly));
    const bounds=[...['x','y'].flatMap(k=>{
      const values=footprint.map(p=>k==='x'?p.x:p.y);
      return [Math.min(...values),Math.max(...values)];
    }),base,top];
    const id='scan:'+box.label+':'+bounds.map(n=>Math.round(n*2)).join(':');
    const floor=rooms.length===1 ? centroid(rooms[0].poly) : undefined;
    result.push({id,label:box.label,center:[c.x,c.y,(top+base)/2],size,footprint,topIn:top,
      yaw:Math.atan2(b.y-a.y,b.x-a.x),source:box.paired?'plane+mesh':box.bottom.length?'mesh':'plane',
      ...(floor && viewer && {sameFloorAsViewer:pointInPolygon({x:viewer[0],y:viewer[1]},rooms[0].poly)}),
      ...(floor && {floorIn:rooms[0].height,floorId:'floor:'+Math.round(floor.x)+':'+Math.round(floor.y)})});
    if (result.length===64) break;
  }
  return result;
}
