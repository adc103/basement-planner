import { addWallBetween } from '../src/core/ops';
import {describe,it,expect,vi} from 'vitest';
import {CanvasTexture,Mesh,MeshBasicMaterial,OrthographicCamera,PlaneGeometry,Vector3,VisibilityState,type World} from '@iwsdk/core';
import {HiddenRegionSchema,PlanSchema,createEmptyPlan} from '../src/core/plan';
import {applyProposal,ProposalReview,ProposalSchema} from '../src/core/proposal';
import {buildAIContext} from '../src/core/aiContext';
import {artifactChips} from '../src/core/chat-artifacts';
import {followFixtures,regionForFixture,containsRegionPoint,hiddenShare,hiddenRegionDistance,pickHiddenRegion,hiddenBoundsSignature} from '../src/core/hidden-regions';
import {FixtureSchema,type Fixture} from '../src/core/plan';
import {reconcileScanFixtures} from '../src/core/roomScan';
import {hiddenClip,writeHiddenClip} from '../src/capture/hidden-portals';
import {PlanStore} from '../src/core/store';
import {IDENTITY} from '../src/core/alignment';
import {INCH_M} from '../src/core/units';
import {defaultAIConfig,normalizeAIConfig} from '../src/ai/config';
import {inpaintSurface} from '../src/ai/inpaint';
import type {HideFill} from '../src/core/hide-fill';
import {DiminishedView,DiminishedViewSystem,configureHiddenSnapshotCamera,hiddenSnapshotMask,hiddenRegionStatus,hiddenMaskPixels,featherPatchAlpha,specForFloor,specsForWalls,specsFor,hideTarget,sameFill,fillKey,HIDDEN_CONTEXT_SCALE} from '../src/plan/diminished-view';
import {roomState} from '../src/app/plan-space';
import { setAppContext } from '../src/app/context';
import { statusBus } from '../src/app/status-bus';
import { AppState } from '../src/app-state-component';
import { createPlanSession } from '../src/app/planSession';
import {writeHiddenStencil,testHiddenStencil,testOpeningStencil} from '../src/capture/reveal-pass';

const r=HiddenRegionSchema.parse({id:'couch-hide',label:'Couch',x:60,y:-120,z:0,width:60,depth:30,height:36});
const wrap=(...changes:unknown[])=>({summary:'Hide couch',changes});
const hide={kind:'hideRealRegion',region:r};
describe('hidden regions',()=>{
 it('validates bounds and defaults and upgrades old plans',()=>{
  expect(r).toMatchObject({mode:'auto',yaw:0,locked:false,brightness:1});
  expect(HiddenRegionSchema.parse({...r,brightness:-3}).brightness).toBe(.2);
  expect(HiddenRegionSchema.parse({...r,brightness:9}).brightness).toBe(1.8);
  expect(HiddenRegionSchema.parse({...r,width:500,height:1})).toMatchObject({width:240,height:6});
  for(const p of [{depth:0},{height:Infinity},{z:-1},{yaw:NaN},{mode:'invalid'}])expect(HiddenRegionSchema.safeParse({...r,...p}).success).toBe(false);
  const {hiddenRegions,...old}=createEmptyPlan();expect(PlanSchema.parse(old).hiddenRegions).toEqual([]);
 });
 it('matches real boxes, preserves the physical fixture, tracks atomic review and undo',()=>{
  const base=applyProposal(createEmptyPlan(),wrap({kind:'placeFixture',fixture:{id:'couch',label:'Couch',shape:'box',category:'couch',kind:'new',x:60,y:-120,z:0,width:60,depth:30,height:36,yaw:.25,attachment:{kind:'floor'}}}));
  const plan={...base,fixtures:base.fixtures.map(f=>({...f,kind:'real' as const}))};
  const region=regionForFixture(plan,plan.fixtures[0])!;expect(region).toMatchObject({fixtureId:'couch',x:60,y:-120,width:60,yaw:.25});
  const review=new ProposalReview(),store=new PlanStore(plan);review.propose(plan,wrap({kind:'hideRealRegion',region}));
  expect(review.changedHiddenRegions.has(region.id)).toBe(true);expect(review.effectivePlan(plan).fixtures).toEqual(plan.fixtures);
  review.previewCompareMode='before';expect(review.effectivePlan(plan).hiddenRegions).toEqual([]);review.previewCompareMode='after';
  expect(review.apply(store)).toBe(true);expect(store.plan.hiddenRegions).toHaveLength(1);expect(artifactChips(ProposalSchema.parse(wrap(hide)))).toContain('Hide: Couch');
  store.undo();expect(store.plan.hiddenRegions).toEqual([]);store.redo();expect(store.plan.hiddenRegions).toHaveLength(1);
  expect(applyProposal(store.plan,wrap({kind:'restoreRealRegion',id:region.id})).hiddenRegions).toEqual([]);
  expect(()=>applyProposal(plan,wrap({kind:'hideRealRegion',region:{...region,fixtureId:'missing'}}))).toThrow(/real box/);
  expect(()=>applyProposal({...plan,hiddenRegions:[{...r,locked:true}]},wrap({kind:'restoreRealRegion',id:r.id}))).toThrow(/locked/);
 });
 it('reports scan availability and filters only detected footprints covered by a hide region',()=>{
  const plan=applyProposal(createEmptyPlan(),wrap(hide));
  const objects=[{label:'Couch',center:[60,-120,18] as [number,number,number],size:[30,20,36] as [number,number,number]},
   {label:'Other',center:[150,-120,18] as [number,number,number],size:[30,20,36] as [number,number,number]}];
  const context=buildAIContext(plan,[],null,null,objects,true);
  expect(context.hasCapture).toBe(true);expect(context.hiddenRegions).toEqual([r]);expect(context.detectedObjects?.map(o=>o.label)).toEqual(['Other']);
  expect(buildAIContext(createEmptyPlan(),[],null).hasCapture).toBe(false);
  expect(containsRegionPoint(r,60,-120,10)).toBe(true);
  const picked=pickHiddenRegion(plan,IDENTITY,{origin:{x:60*INCH_M,y:.5,z:0},dir:{x:0,y:0,z:-1}});
  expect(picked?.region.id).toBe(r.id);
 });
});
describe('inpainting snapshot projection',()=>{
 it.each([[108,60,84,36],[60,108,36,84]])('clips a surface slab and preserves physical scale in a square %s by %s inch snapshot',(width,height,maskWidth,maskHeight)=>{
  const cam=new OrthographicCamera(),span=Math.max(width,height)*INCH_M;
  configureHiddenSnapshotCamera(cam,width*INCH_M,height*INCH_M);
  expect(cam.near).toBeCloseTo(11.65);expect(cam.far).toBeCloseTo(12.35);
  expect(cam.left).toBeCloseTo(-span/2);expect(cam.right).toBeCloseTo(span/2);
  expect(cam.bottom).toBeCloseTo(-span/2);expect(cam.top).toBeCloseTo(span/2);
  expect(cam.right-cam.left).toBe(span);expect(cam.top-cam.bottom).toBe(span);
  expect((cam.right-cam.left)/(cam.top-cam.bottom)).toBe(1);
  const {mw,mh,x,y}=hiddenSnapshotMask({width:width*INCH_M,height:height*INCH_M,maskWidth:maskWidth*INCH_M,maskHeight:maskHeight*INCH_M,offsetX:4*INCH_M,offsetY:-3*INCH_M});
  expect(mw/mh).toBeCloseTo(maskWidth/maskHeight);
  expect(mw).toBeCloseTo(512*maskWidth/Math.max(width,height));
  expect(mh).toBeCloseTo(512*maskHeight/Math.max(width,height));
  expect(x+mw/2).toBeCloseTo(256+512*4/Math.max(width,height));
  expect(y+mh/2).toBeCloseTo(256+512*3/Math.max(width,height));
 });
});
describe('inpainting',()=>{
 const config={...defaultAIConfig('openrouter'),apiKey:'mock-token'},url='data:image/png;base64,AQIDBA==';
 it('posts multimodal masked input to OpenRouter and decodes the returned data URL',async()=>{
  const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({choices:[{message:{images:[{image_url:{url}}]}}]}));
  const result=await inpaintSurface(config,url,url,'floor',undefined,fetcher);
  expect(result?.type).toBe('image/png');expect(Array.from(new Uint8Array(await result!.arrayBuffer()))).toEqual([1,2,3,4]);
  const [endpoint,init]=fetcher.mock.calls[0];expect(endpoint).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(JSON.parse(String(init?.body))).toMatchObject({model:'google/gemini-3.1-flash-image-preview',modalities:['image','text'],messages:[{role:'user',content:[{type:'text'},{type:'image_url',image_url:{url}},{type:'image_url',image_url:{url}}]}]});
  expect(normalizeAIConfig({...config,imageModel:'custom/image'}).imageModel).toBe('custom/image');
 });
 it('returns neutral-fallback signals on HTTP, JSON, invalid image, and no provider',async()=>{
  for(const result of [new Response('failed',{status:503}),new Response('invalid'),Response.json({choices:[]})])expect(await inpaintSurface(config,url,url,'wall',undefined,vi.fn<typeof fetch>().mockResolvedValue(result))).toBeNull();
  const fetcher=vi.fn<typeof fetch>();expect(await inpaintSurface(defaultAIConfig(),url,url,'floor',undefined,fetcher)).toBeNull();expect(fetcher).not.toHaveBeenCalled();
  const abort=new AbortController();abort.abort();await expect(inpaintSurface(config,url,url,'floor',abort.signal,fetcher)).rejects.toMatchObject({name:'AbortError'});
 });
});
it('keeps stencil bits independent, reuses the region cache and disposes render targets, patch textures and geometry',()=>{
 expect(writeHiddenStencil.stencilWriteMask&testOpeningStencil.stencilFuncMask).toBe(0);expect(testHiddenStencil.stencilFuncMask).toBe(2);
 const world={createTransformEntity:(object3D:Mesh,parent?:{parent?:{object3D:Mesh}})=>{
  parent?.parent?.object3D.add(object3D);return {object3D,active:true,addComponent:vi.fn(),removeComponent:vi.fn(),dispose:()=>object3D.removeFromParent()};
 }} as unknown as World;
 const view=new DiminishedView(world),plan=applyProposal(createEmptyPlan(),wrap(hide));view.sync(plan);
 const entry=view.entries.get(r.id)!;expect(entry.entity.addComponent).not.toHaveBeenCalled();view.sync(plan);expect(view.entries.get(r.id)).toBe(entry);
 const head = new Vector3((r.x + r.width / 2 + 40) * INCH_M, 1.6, r.y * INCH_M);
 view.paint(true, head, false, '', 0);
 expect(entry.mask.visible).toBe(true);
 expect(entry.backdrop.material.color.r).toBeLessThan(.5);
 expect(entry.border.visible).toBe(false);
 view.paint(true, head, false, '', 0, '', r.id);
 expect(entry.border.visible).toBe(true);
 view.paint(true, head, false, '', 0, r.id);
 expect(entry.border.visible).toBe(true);
 head.x = (r.x + r.width / 2 + 5) * INCH_M;
 view.paint(true, head, false, '', 1);
 expect(entry.mask.visible).toBe(false);
 expect(entry.border.visible).toBe(true);
 expect(hiddenRegionStatus(r.id)).toBe('Getting close. Showing the real object.');
 expect(statusBus.toast(2)).toBe('Getting close. Showing the real object.');
 head.x = (r.x + r.width / 2 + 40) * INCH_M;
 view.paint(true, head, false, '', 3);
 expect(entry.mask.visible).toBe(true);
 statusBus.reset();
 const texture=new CanvasTexture({} as HTMLCanvasElement),geo=new PlaneGeometry(),mat=new MeshBasicMaterial({map:texture}),mesh=new Mesh(geo,mat);
 entry.patches.push({ mesh, texture });
 entry.attempted = true;
 const fallbackRed = entry.backdrop.material.color.r;
 const dim = {...r, brightness: .55};
 view.sync({...plan, hiddenRegions: [dim]});
 expect(entry.backdrop.material.color.r).toBeCloseTo(fallbackRed * .55);
 expect(mat.color.r).toBeCloseTo(.55);
 const dispose = [texture, geo, mat].map(x => vi.spyOn(x, 'dispose'));
 view.sync({...plan, hiddenRegions: [{...dim, x: 80}]});
 for (const d of dispose) expect(d).toHaveBeenCalledOnce();
 expect(view.entries.get(r.id)).toBe(entry);
 expect(entry.mask.position.x).toBeCloseTo(80 * INCH_M);
 view.sync({...plan, hiddenRegions: [{...dim, x: 80, mode: 'ghost'}]});
 view.paint(true, head, false, '', 4);
 expect(entry.mask.visible).toBe(false);
 expect(entry.border.visible).toBe(true);
 const next=view.entries.get(r.id)!;const target=vi.spyOn(view.snapshot.target,'dispose'),box=vi.spyOn(next.mask.geometry,'dispose'),mask=vi.spyOn(next.mask.material as MeshBasicMaterial,'dispose');
 view.dispose();for(const d of [target,box,mask])expect(d).toHaveBeenCalledOnce();expect(view.entries.size).toBe(0);
});

it('keeps whole-floor visibility off when a hidden region uses a planned floor finish', () => {
 const session = createPlanSession({ storage: null });
 session.store.load(applyProposal(createEmptyPlan(), wrap(hide)));
 session.store.edit('Set LVP', draft => { draft.settings.defaultFloorFinish = 'lvp'; });
 setAppContext({ session, transform: IDENTITY });
 const app = {
   getValue: (_component: typeof AppState, field: string) => field === 'showHiddenRegions',
   setValue: vi.fn(),
 };
 const paint = vi.fn(() => 1);
 const system = Object.assign(Object.create(DiminishedViewSystem.prototype), {
   view: { sync: vi.fn(), paint },
   queries: { app: { entities: new Set([app]) } },
   world: { visibilityState: { peek: () => VisibilityState.Visible } },
   player: { head: { getWorldPosition: (out: Vector3) => out.set(0, 1.6, 0) } },
   head: new Vector3(), visibleScanRegions: [], sentBounds: new Map(),
 });
 const ready = roomState.ready;
 try {
   roomState.ready = true;
   system.update();
   expect(paint).toHaveBeenCalledWith(true, expect.any(Vector3), false, '', expect.any(Number), '', '');
   expect(app.setValue.mock.calls.some(([, field]) => field === 'showFloorFinishes')).toBe(false);
 } finally { roomState.ready = ready; session.dispose(); }
});

it('renders a 2.5x context with a binary mask and smooth alpha feather',()=>{
 const spec=specForFloor(r);expect(spec.width/spec.maskWidth).toBeCloseTo(HIDDEN_CONTEXT_SCALE);expect(spec.height/spec.maskHeight).toBeCloseTo(2.5);
 const mask=hiddenMaskPixels(spec);expect(mask[0]).toBe(0);expect(mask[(256*512+256)*4]).toBe(255);expect(mask[3]).toBe(255);
 const rgba=new Uint8ClampedArray(20*20*4).fill(255);featherPatchAlpha(rgba,20,20,5,5);
 expect(rgba[3]).toBe(0);expect(rgba[(10*20+10)*4+3]).toBe(255);expect(rgba[(10*20+2)*4+3]).toBeGreaterThan(0);expect(rgba[(10*20+2)*4+3]).toBeLessThan(255);
});

it('includes both adjacent physical walls for a corner hide',()=>{
 const store=new PlanStore(createEmptyPlan());
 store.edit('corner',d=>{
  addWallBetween(d,{x:28,y:-138},{x:28,y:0},{kind:'existing',height:96,thickness:4});
  addWallBetween(d,{x:28,y:-138},{x:180,y:-138},{kind:'existing',height:96,thickness:4});
 });
 const specs=specsForWalls(store.plan,r);
 expect(specs).toHaveLength(2);
 expect(specs.every(s=>s.width>=s.maskWidth&&s.height>=s.maskHeight)).toBe(true);
});


const fillFor=(id:string):HideFill=>{
 const tri=()=>new Float32Array([0,0,0, 1,0,0, 0,1,0]);
 return {id,masks:[tri(),tri(),tri()],block:tri(),mean:[.4,.3,.2],
  pictures:[{origin:[0,0,0],u:[1,0,0],v:[0,0,1],span:2,size:2,rgba:new Uint8Array(16).fill(200)}]};
};
it('shows the scan in place of a hidden object by itself, without an image model',async()=>{
 const {syncReadyHiddenRegions}=await import('../src/capture/hidden-portals');
 const view=new DiminishedView(fakeWorld()),plan=applyProposal(createEmptyPlan(),wrap(hide));view.sync(plan);
 const entry=view.entries.get(r.id)!,head=new Vector3((r.x+r.width/2+40)*INCH_M,1.6,r.y*INCH_M);
 const state={regions:[] as typeof plan.hiddenRegions,candidates:[entry.region],targets:[],key:'',candidateKey:r.id};
 const ready=(id:string)=>view.ready(id),bounds=()=>hiddenBoundsSignature(entry.region);
 view.paint(true,head,true,'capture',0);
 expect(entry.mask.visible&&entry.backdrop.visible).toBe(true);
 expect(syncReadyHiddenRegions(state,ready)).toBe(false);expect(state.regions).toEqual([]);
 view.show([fillFor(r.id)],bounds);view.paint(true,head,true,'capture',1);
 const shown=entry.shown!;
 expect(entry.mask.visible||entry.backdrop.visible).toBe(false);
 expect([...shown.masks,shown.backing,shown.block,...shown.pictures].every(m=>m.visible)).toBe(true);
 expect(syncReadyHiddenRegions(state,ready)).toBe(true);expect(state.regions).toEqual([r]);
 // The tightest mask is drawn first: a wider one in front would hide it.
 expect(shown.masks.map(m=>m.renderOrder)).toEqual(shown.masks.map(m=>m.renderOrder).sort((a,b)=>a-b));
 expect(shown.masks.at(-1)!.material.stencilRef).toBe(6);
 // Walking up brings the real one back from the top; planned finishes and moving it drop the scan.
 view.paint(true,new Vector3((r.x+r.width/2+30)*INCH_M,1.6,r.y*INCH_M),true,'capture',2);
 expect(shown.masks[0]!.scale.y).toBeCloseTo(.5);
 view.sync({...plan,hiddenRegions:[{...r,mode:'planned'}]});view.paint(true,head,true,'capture',3);
 expect(shown.pictures[0]!.visible).toBe(false);expect(entry.mask.visible).toBe(true);
 const gone=vi.spyOn(shown.textures[0]!,'dispose');
 view.sync({...plan,hiddenRegions:[{...r,x:90}]});
 expect(gone).toHaveBeenCalledOnce();expect(view.ready(r.id)).toBe(false);
 // An answer for where it used to be is not shown.
 view.show([fillFor(r.id)],()=>hiddenBoundsSignature(r));expect(view.ready(r.id)).toBe(false);
 view.dispose();
});
it('asks an image model only when told to, over the scan fill',()=>{
 const view=new DiminishedView(fakeWorld()),plan=applyProposal(createEmptyPlan(),wrap(hide));view.sync(plan);
 const entry=view.entries.get(r.id)!;view.show([fillFor(r.id)],()=>hiddenBoundsSignature(r));
 expect(entry.wantsImage).toBe(false);
 view.retry(r.id);expect(entry).toMatchObject({wantsImage:true,fresh:false});
 entry.patches.push({mesh:new Mesh(new PlaneGeometry(),new MeshBasicMaterial()),texture:new CanvasTexture({} as HTMLCanvasElement)});
 view.retry(r.id);expect(entry.fresh).toBe(true);expect(entry.patches).toHaveLength(0);expect(view.ready(r.id)).toBe(true);
 view.dispose();
});
it('tells the scan worker about the real walls beside it, even one marked for removal',()=>{
 const store=new PlanStore(createEmptyPlan());
 store.edit('walls',d=>{
  addWallBetween(d,{x:0,y:-140},{x:300,y:-140},{kind:'existing',height:96,thickness:4});
  addWallBetween(d,{x:0,y:-60},{x:300,y:-60},{kind:'existing',height:96,thickness:4});
  addWallBetween(d,{x:0,y:-139},{x:300,y:-139},{kind:'new',height:96,thickness:4});
  d.walls[0]!.demolish=true;
 });
 const {walls,...box}=hideTarget(store.plan,r);
 expect(box).toMatchObject({id:r.id,x:expect.closeTo(60*INCH_M),width:expect.closeTo(60*INCH_M)});
 expect(walls).toHaveLength(1);
 expect(walls[0]).toMatchObject({nx:expect.closeTo(0),nz:1,d:expect.closeTo(-138*INCH_M,3)});
});

const scanned=(x:number,extra={}):Fixture=>FixtureSchema.parse({id:'couch',label:'couch',shape:'box',category:'couch',kind:'real',source:'scan',
 scanKey:'couch:'+x,x,y:-120,z:0,width:80,depth:36,height:34,yaw:0,attachment:{kind:'floor'},...extra});
const fakeWorld=()=>({createTransformEntity:(object3D:Mesh)=>({object3D,active:true,dispose:()=>object3D.removeFromParent()})}) as unknown as World;
function hiddenCouch(){
 const store=new PlanStore(createEmptyPlan());
 store.edit('room',d=>{
  addWallBetween(d,{x:0,y:-140},{x:300,y:-140},{kind:'existing',height:96,thickness:4});
  addWallBetween(d,{x:300,y:-140},{x:300,y:200},{kind:'existing',height:96,thickness:4});
  d.fixtures.push(scanned(60));
 });
 store.edit('hide',d=>{d.hiddenRegions.push(regionForFixture(store.plan,store.plan.fixtures[0]!)!);});
 return store;
}
it('follows furniture a room scan finds moved or resized, and undo still restores the object',()=>{
 const store=hiddenCouch();
 store.refreshScanFixtures(p=>reconcileScanFixtures(p,[{...scanned(156),id:'scan-new'}]));
 const [couch]=store.plan.fixtures,[region]=store.plan.hiddenRegions;
 expect(region).toMatchObject({fixtureId:couch!.id,x:156,y:-120,width:80});
 store.undo();expect(store.plan.hiddenRegions).toEqual([]);
 store.redo();expect(store.plan.hiddenRegions[0]!.x).toBe(156);
});
it('keeps an adjusted area adjusted while following, and leaves a locked one alone',()=>{
 const before=[scanned(60)],after=[scanned(100,{y:-60,yaw:Math.PI/2,width:86})];
 const region=HiddenRegionSchema.parse({...regionForFixture({...createEmptyPlan(),fixtures:before},before[0]!),x:70,width:100});
 const [moved]=followFixtures([region],before,after);
 expect(moved!.x).toBeCloseTo(100);expect(moved!.y).toBeCloseTo(-50);
 expect(moved).toMatchObject({width:106,depth:36,yaw:Math.PI/2});
 const locked=[{...region,locked:true}];
 expect(followFixtures(locked,before,after)).toBe(locked);
 const same=[region];
 expect(followFixtures(same,before,[scanned(60)])).toBe(same);
});
it('brings the real object back between three and two feet away',()=>{
 expect(hiddenRegionDistance(r,r.x+r.width/2+30,r.y)).toBeCloseTo(30);
 expect(hiddenRegionDistance(r,r.x,r.y)).toBe(0);
 expect([40,36,30,24,5].map(hiddenShare)).toEqual([1,1,.5,0,0]);
 const view=new DiminishedView(fakeWorld()),plan=applyProposal(createEmptyPlan(),wrap(hide));view.sync(plan);
 const entry=view.entries.get(r.id)!,at=(inches:number)=>{view.paint(true,new Vector3((r.x+r.width/2+inches)*INCH_M,1.6,r.y*INCH_M),false,'',0);return entry.mask.scale.y/INCH_M;};
 const full=at(48);
 expect(at(30)).toBeCloseTo(full/2);
 expect(entry.mask.position.y-entry.mask.scale.y/2).toBeCloseTo(0);
 expect(at(48)).toBeCloseTo(full);
 view.dispose();
});
it('covers a little past the sides and top, with the scan portal to match',()=>{
 const view=new DiminishedView(fakeWorld());view.sync(applyProposal(createEmptyPlan(),wrap(hide)));
 const {mask,border}=view.entries.get(r.id)!;
 expect(mask.scale.toArray().map(v=>v/INCH_M)).toEqual([65,38.5,35].map(v=>expect.closeTo(v)));
 expect(mask.position.y-mask.scale.y/2).toBeCloseTo(0);
 expect(border.scale.x/INCH_M).toBeCloseTo(60);
 writeHiddenClip([r],IDENTITY);
 const half=hiddenClip.hiddenExtents.value[0]!,center=hiddenClip.hiddenCenters.value[0]!;
 expect([half.x,half.y,half.z]).toEqual(mask.scale.toArray().map(v=>expect.closeTo(v/2)));
 expect(center.y).toBeCloseTo(mask.position.y);
 writeHiddenClip([],IDENTITY);view.dispose();
});
it('drops a paid fill only when the surfaces behind the area change',()=>{
 const store=hiddenCouch(),view=new DiminishedView(fakeWorld());view.sync(store.plan);
 const entry=[...view.entries.values()][0]!;
 const fill=()=>{entry.attempted=true;entry.specs=specsFor(store.plan,entry.region);
  entry.patches.push({mesh:new Mesh(new PlaneGeometry(),new MeshBasicMaterial()),texture:new CanvasTexture({} as HTMLCanvasElement)});};
 fill();
 store.edit('paint',d=>{d.walls[1]!.paint='white';});view.sync(store.plan);
 store.edit('far wall',d=>{addWallBetween(d,{x:600,y:0},{x:700,y:0},{kind:'new',height:96,thickness:4});});view.sync(store.plan);
 store.refreshScanFixtures(p=>reconcileScanFixtures(p,[{...scanned(61),id:'jitter'}]));view.sync(store.plan);
 expect(entry.region.x).toBe(61);expect(entry.patches).toHaveLength(1);
 store.refreshScanFixtures(p=>reconcileScanFixtures(p,[{...scanned(156),id:'moved'}]));view.sync(store.plan);
 expect(entry.patches).toHaveLength(0);expect(entry.attempted).toBe(false);
 fill();
 store.edit('take the wall out',d=>{d.walls[0]!.demolish=true;});view.sync(store.plan);
 expect(entry.patches).toHaveLength(0);
 view.dispose();
});
it('names a saved fill by scan, placement, model and patch',()=>{
 const [floor,wall]=specsFor(hiddenCouch().plan,HiddenRegionSchema.parse({...r,x:60}));
 const key=fillKey('scan:0,0,0','model-a',floor!);
 expect(fillKey('scan:0,0,0','model-a',specForFloor({...r,x:60}))).toBe(key);
 expect(new Set([key,fillKey('scan:1,0,0','model-a',floor!),fillKey('scan:0,0,0','model-b',floor!),fillKey('scan:0,0,0','model-a',wall!),
  fillKey('scan:0,0,0','model-a',specForFloor({...r,x:80}))]).size).toBe(5);
 expect(sameFill([floor!],[floor!,wall!])).toBe(false);
});
