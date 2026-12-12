import { describe,expect,it,vi } from 'vitest';
import { BufferAttribute,BufferGeometry,RepeatWrapping,SRGBColorSpace } from '@iwsdk/core';
import { CustomMaterialSchema } from '../src/core/materials';
import { createEmptyPlan,PlanSchema } from '../src/core/plan';
import { applyProposal,ProposalReview,ProposalSchema } from '../src/core/proposal';
import { PlanStore } from '../src/core/store';
import { buildAIContext } from '../src/core/aiContext';
import { floorRegions } from '../src/core/flooring';
import { artifactChips } from '../src/core/chat-artifacts';
import { ProceduralMaterialCache,synthesizeMaterial,physicalUV,applyPhysicalUV } from '../src/plan/procedural-materials';
import { INCH_M } from '../src/core/units';
import { viewfinderSize,CameraViewfinder } from '../src/ui/camera-viewfinder';
import { FixtureModels } from '../src/plan/fixture-models';

const oak=CustomMaterialSchema.parse({name:'Warm White Oak',pattern:'plank',baseColor:'#c8af91',secondaryColor:'#aa8665',groutColor:'#5f4633',tileWidthIn:7,tileHeightIn:48});
const wrap=(...changes:unknown[])=>({summary:'Match oak',changes});
const define={kind:'defineMaterial',id:'oak',material:oak};
const assign=(target:string,id?:string,materialId:string|null='oak')=>({kind:'setSurfaceMaterial',target,id,materialId});
function roomPlan(){
 const points=[{x:0,y:0},{x:120,y:0},{x:120,y:100},{x:0,y:100}];
 return applyProposal(createEmptyPlan(),wrap(...points.map((a,i)=>({kind:'addWall',a,b:points[(i+1)%4]})),{kind:'upsertRoom',seed:{x:60,y:50},name:'Studio'},
 {kind:'placeFixture',fixture:{id:'chair',kind:'new',shape:'box',category:'chair',x:30,y:30,z:0,width:20,depth:20,height:30,attachment:{kind:'floor'}}}));
}
describe('reusable custom finishes',()=>{
 it('validates colors, scale and PBR values and migrates an old plan',()=>{
  expect(oak).toMatchObject({rotationDeg:0,roughness:.75,metalness:0,bumpStrength:.35});
  expect(CustomMaterialSchema.parse({...oak,tileWidthIn:500,tileHeightIn:.2})).toMatchObject({tileWidthIn:120,tileHeightIn:1});
  for(const patch of [{baseColor:'red'},{tileWidthIn:0},{roughness:.01},{metalness:1.1},{bumpStrength:-.1},{rotationDeg:Infinity},{pattern:'unknown'}])expect(CustomMaterialSchema.safeParse({...oak,...patch}).success).toBe(false);
  const {materials,...old}=createEmptyPlan();expect(PlanSchema.parse(old).materials).toEqual({});
 });
 it('validates references, assigns every target, tracks definition-only edits and supports comparison/undo',()=>{
  const base=roomPlan(),room=base.rooms[0].id,wall=base.walls[0].id,store=new PlanStore(base),review=new ProposalReview();
  const input=wrap(define,assign('wall',wall),assign('room-floor',room),assign('room-ceiling',room),assign('fixture','chair'),assign('default-floor'));
  expect(()=>applyProposal(base,wrap(assign('wall',wall)))).toThrow(/undefined/);
  expect(()=>applyProposal(base,wrap(define,assign('wall','missing')))).toThrow();
  review.propose(base,input);
  expect(review.changedWalls.has(wall)).toBe(true);expect(review.changedRooms.has(room)).toBe(true);expect(review.changedCeilings.has(room)).toBe(true);expect(review.changedFixtures.has('chair')).toBe(true);expect(review.changedDefaultFloor).toBe(true);
  review.previewCompareMode='before';expect(review.effectivePlan(base)).toBe(base);review.previewCompareMode='after';
  expect(review.effectivePlan(base).walls[0].materialId).toBe('oak');expect(review.apply(store)).toBe(true);
  const assigned=store.plan;expect(assigned.materials.oak).toEqual(oak);expect(floorRegions(assigned)[0].materialId).toBe('oak');
  const ctx=buildAIContext(assigned,[],null);expect(ctx.materials).toEqual([{id:'oak',...oak}]);expect(ctx.walls.find(w=>w.id===wall)?.materialId).toBe('oak');expect(ctx.rooms[0].floorMaterialId).toBe('oak');expect(ctx.fixtures[0].materialId).toBe('oak');
  expect(artifactChips(ProposalSchema.parse(input))).toContain(oak.name);expect(artifactChips(ProposalSchema.parse(wrap(assign('wall',wall))),assigned.materials)).toEqual([oak.name]);
  review.propose(assigned,wrap({...define,material:{...oak,rotationDeg:90}}));expect(review.changedWalls.has(wall)).toBe(true);expect(review.changedCeilings.has(room)).toBe(true);expect(review.changedFixtures.has('chair')).toBe(true);
  const cleared=applyProposal(assigned,wrap(assign('wall',wall,null),assign('room-floor',room,null),assign('room-ceiling',room,null),assign('fixture','chair',null),assign('default-floor',undefined,null)));
  expect(cleared.walls[0].materialId).toBeUndefined();expect(cleared.rooms[0].floorMaterialId).toBeUndefined();expect(cleared.settings.defaultFloorMaterialId).toBeUndefined();
  store.undo();expect(store.plan.materials).toEqual({});store.redo();expect(store.plan.materials.oak).toEqual(oak);
 });
 it('prevents changing a finish on a locked surface',()=>{
  const base=roomPlan(),id=base.walls[0].id,assigned=applyProposal(base,wrap(define,assign('wall',id)));
  const locked={...assigned,walls:assigned.walls.map(w=>w.id===id?{...w,locked:true}:w)};
  expect(()=>applyProposal(locked,wrap({...define,material:{...oak,rotationDeg:90}}))).toThrow(/locked/);
  expect(()=>applyProposal(locked,wrap(assign('wall',id,null)))).toThrow(/unlocked/);
 });
});
describe('procedural PBR atlases',()=>{
 it('generates deterministic distinct opaque PBR maps for every pattern',()=>{
  const patterns=CustomMaterialSchema.shape.pattern.options;
  const seen=new Set<string>();
  for(const pattern of patterns){
    const d={...oak,pattern};const one=synthesizeMaterial(d,32),two=synthesizeMaterial(d,32);
    expect(one).toEqual(two);expect(one.albedo).toHaveLength(32*32*4);expect(one.albedo[3]).toBe(255);
    expect(one.bump).not.toEqual(one.albedo);seen.add(Array.from(one.albedo).join(','));
  }
  expect(seen.size).toBe(patterns.length);
 });
 it('calibrates width, height and rotation in metres',()=>{
  expect(physicalUV(7*INCH_M,48*INCH_M,oak)).toEqual([.25,.25]);
  const rotated=physicalUV(0,7*INCH_M,{...oak,rotationDeg:90});expect(rotated[0]).toBeCloseTo(.25);expect(rotated[1]).toBeCloseTo(0);
  const geo=new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array([0,0,0,7*INCH_M,0,48*INCH_M]),3));
  applyPhysicalUV(geo,oak);expect(geo.getAttribute('uv').getX(1)).toBeCloseTo(.25);expect(geo.getAttribute('uv').getY(1)).toBeCloseTo(.25);geo.dispose();
 });
 it('reuses maps across variants and releases every GPU resource on eviction and teardown',()=>{
  const canvas=()=>({width:0,height:0,getContext:()=>({createImageData:(w:number,h:number)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:vi.fn()})}) as unknown as HTMLCanvasElement;
  const cache=new ProceduralMaterialCache(canvas),a=cache.get('oak',oak),b=cache.get('oak',{...oak},'ghost',{transparent:true});
  expect(cache.get('oak',{...oak})).toBe(a);expect(a.map).toBe(b.map);expect(a.bumpMap).toBe(b.bumpMap);expect(a.roughnessMap).toBe(b.roughnessMap);expect(a.map?.colorSpace).toBe(SRGBColorSpace);expect(a.map?.wrapS).toBe(RepeatWrapping);
  const spies=[a,b,a.map!,a.bumpMap!,a.roughnessMap!].map(x=>vi.spyOn(x,'dispose'));
  cache.sync({oak:{...oak}});for(const spy of spies)expect(spy).not.toHaveBeenCalled();
  cache.sync({oak:{...oak,rotationDeg:90}});for(const spy of spies)expect(spy).toHaveBeenCalledOnce();
  const next=cache.get('oak',{...oak,rotationDeg:90}),remaining=[next,next.map!,next.bumpMap!,next.roughnessMap!].map(x=>vi.spyOn(x,'dispose'));cache.dispose();for(const spy of remaining)expect(spy).toHaveBeenCalledOnce();
 });
 it('renders material-only box fixtures without a model and retains exact dimensions',()=>{
  const base=roomPlan(),plan=applyProposal(base,wrap(define,assign('fixture','chair'))),models=new FixtureModels();
  models.rebuild(plan,null);expect(models.hasVisual('chair')).toBe(true);
  const box=models.boxes.children[0].children[0] as import('@iwsdk/core').Mesh;
  expect(box.scale.x).toBeCloseTo(20*INCH_M);expect(box.geometry.getAttribute('uv').count).toBe(box.geometry.getAttribute('position').count);
  expect((box.material as import('@iwsdk/core').MeshStandardMaterial).name).toBe('CustomMaterial:oak:fixture');
  models.dispose();
 });
});
it('fits the uncropped camera frame inside a fixed compact monitor',()=>{
 const size=viewfinderSize(1920,1080);expect(size.width).toBeLessThanOrEqual(.24);expect(size.height).toBeLessThanOrEqual(.135);expect(size.width/size.height).toBeCloseTo(16/9);
 const portrait=viewfinderSize(1080,1920);expect(portrait.width/portrait.height).toBeCloseTo(9/16);expect(portrait.height).toBeLessThanOrEqual(.135);
 expect(viewfinderSize(0,0).aspect).toBeCloseTo(16/9);
 const frame=new CameraViewfinder(),plane=frame.mesh.children[0] as import('@iwsdk/core').Mesh;
 const uv=plane.geometry.getAttribute('uv');expect(Array.from(uv.array)).toEqual([0,1,1,1,0,0,1,0]);frame.dispose();
});
