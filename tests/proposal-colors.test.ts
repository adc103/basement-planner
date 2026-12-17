import { ArchitectureMotion } from '../src/plan/architecture-motion';
import { openingGeometry, shapeKey } from '../src/capture/reveal-system';
import { revealShapes } from '../src/core/reveal';
import type { Plan } from '../src/core/plan';
import { Color, Group, Mesh, MeshStandardMaterial } from '@iwsdk/core';
import { describe,expect,it,vi } from 'vitest';
import { PlanViewSystem, visibleCutoutIds,cutoutEdges,proposalHighlightPositions } from '../src/plan/plan-view';
import { ProceduralMaterialCache } from '../src/plan/procedural-materials';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { addWallBetween,addCutout,rectCutout } from '../src/core/ops';
import { ProposalReview } from '../src/core/proposal';
import { changedWallLayerMask } from '../src/app/show-layers';
import { AppState,Tool,Selection } from '../src/app-state-component';
import { INCH_M } from '../src/core/units';
import { IDENTITY } from '../src/core/alignment';

describe('visible proposal finishes',()=>{
 it('draws wireframes only for cutout tools or an individually selected cutout',()=>{
  const store=new PlanStore(createEmptyPlan());
  let wall='',other='',cut='',colored='';
  store.edit('Seed',d=>{
   wall=addWallBetween(d,{x:0,y:0},{x:120,y:0},{kind:'existing',height:96,thickness:6})!;
   other=addWallBetween(d,{x:0,y:100},{x:120,y:100},{kind:'existing',height:96,thickness:6})!;
   cut=addCutout(d,wall,rectCutout({u:12,v:12},{u:24,v:24}))!;
   addCutout(d,wall,rectCutout({u:36,v:12},{u:48,v:24}))!;
   colored=addCutout(d,other,rectCutout({u:12,v:12},{u:24,v:24}))!;
   d.cutouts.find(c=>c.id===colored)!.color='#00ff00';
  });
  const review=new ProposalReview(),base=store.plan;
  review.propose(base,{summary:'Recolor',changes:[{kind:'patchCutout',id:cut,patch:{color:'#ff00ff'}}]});
  const after=review.effectivePlan(base);
  const hidden = visibleCutoutIds(Tool.Workspace, Selection.Wall, wall);
  expect(cutoutEdges(after, IDENTITY, hidden)).toHaveLength(0);
  expect(visibleCutoutIds(Tool.Workspace, Selection.None, '')).toBe('');
  const selected = visibleCutoutIds(Tool.Workspace, Selection.Cutout, cut);
  expect(selected).toBe(cut);
  const rgb: number[] = [];
  expect(cutoutEdges(after, IDENTITY, selected, rgb)).toHaveLength(48);
  expect(rgb.slice(0, 3)).toEqual([1, 0, 1]);
  expect(proposalHighlightPositions(after, review)).toHaveLength(0);
  expect(visibleCutoutIds(Tool.Cutout, Selection.Wall, wall)).toBeNull();
  expect(visibleCutoutIds(Tool.Delete, Selection.None, '')).toBeNull();
 });
 it.each([false, true])('creates opaque offset real paint in Workspace with layers off (cutout: %s)', withCutout => {
  const store=new PlanStore(createEmptyPlan());let real='',planned='';
  store.edit('Seed',d=>{real=addWallBetween(d,{x:0,y:0},{x:120,y:0},{kind:'existing',height:96,thickness:6})!;planned=addWallBetween(d,{x:0,y:100},{x:120,y:100},{kind:'new',height:96,thickness:4.5})!;});
  if (withCutout) store.edit('Add opening', draft => {
    addCutout(draft, real, rectCutout({ u: 12, v: 12 }, { u: 24, v: 24 }));
  });
  const review=new ProposalReview();review.propose(store.plan,{summary:'Paint',changes:[
   {kind:'patchWall',id:real,patch:{paint:'gray'}},
   {kind:'defineMaterial',id:'navy',material:{name:'Navy',pattern:'drywall',baseColor:'#223366',tileWidthIn:12,tileHeightIn:12}},
   {kind:'setSurfaceMaterial',target:'wall',id:planned,materialId:'navy'},
  ]});
  const plan=review.effectivePlan(store.plan),original=structuredClone(plan),mask=changedWallLayerMask(plan,review.changedWalls);
  expect(mask).toBe(3);
  const meshes:Mesh[]=[],parent=new Group();
  const world={createTransformEntity:(object:Group|Mesh)=>{if(object instanceof Mesh)meshes.push(object);parent.add(object);return {object3D:object,addComponent:vi.fn(),hasComponent:()=>false,dispose:()=>object.removeFromParent()};}};
  const view=Object.assign(Object.create(PlanViewSystem.prototype),{motion:new ArchitectureMotion(),customWalls:[],wallMaterials:new ProceduralMaterialCache(),paintMaterials:new Map(),display:'ghost',inXR:true,world});
  const app={getValue:(_c:unknown,key:string)=>key==='tool'?Tool.Workspace:key==='selectedKind'?Selection.Wall:key==='selectedId'?planned:false};
  try{
   view.drawCustomWalls(plan,app,!!(mask&1),!!(mask&2));
   expect(meshes.map(m=>m.name)).toEqual(['PaintedWall:'+real,'CustomWallMaterial:'+planned]);
   for(const mesh of meshes){const mat=mesh.material as MeshStandardMaterial;expect(mat.opacity).toBe(1);expect(mat.depthWrite).toBe(true);expect(mesh.geometry.getAttribute('position').count).toBeGreaterThan(0);}
   meshes[0].geometry.computeBoundingBox();
   meshes[1].geometry.computeBoundingBox();
   expect(meshes[0].geometry.boundingBox!.min.z).toBeCloseTo(-3.6 * INCH_M);
   expect(meshes[0].geometry.boundingBox!.max.z).toBeCloseTo(3.6 * INCH_M);
   expect(meshes[1].geometry.boundingBox!.max.z).toBeCloseTo(102.25 * INCH_M);
   expect(plan).toEqual(original);
   expect((meshes[1].material as MeshStandardMaterial).color.getHex()).toBe(new Color('#223366').getHex());
  }finally{view.clearCustomWalls();view.wallMaterials.dispose();for(const mat of view.paintMaterials.values())mat.dispose();}
 });
});

it('previews and commits cutout jamb vertex colors, restoring the old geometry key in Before', () => {
  const store = new PlanStore(createEmptyPlan());
  let cutout = '';
  store.edit('Add a cutout', draft => {
    const wall = addWallBetween(draft, { x: 0, y: 0 }, { x: 120, y: 0 }, { kind: 'existing', height: 96, thickness: 6 })!;
    cutout = addCutout(draft, wall, rectCutout({ u: 12, v: 12 }, { u: 36, v: 36 }))!;
  });
  const scanShape = (plan: Plan) => revealShapes(plan).find(shape => shape.id === cutout)!;
  const vertexColor = (shape: ReturnType<typeof scanShape>) => {
    const { caps, sides, prism } = openingGeometry(shape.outline, -.08, .08, shape.color);
    try {
      return Array.from(sides.getAttribute('color').array.slice(0, 3));
    } finally { caps.dispose(); sides.dispose(); prism.dispose(); }
  };
  const base = store.plan;
  const original = scanShape(base);
  const review = new ProposalReview();
  review.propose(base, { summary: 'Magenta jamb', changes: [{ kind: 'patchCutout', id: cutout, patch: { color: '#ff00ff' } }] });
  const after = scanShape(review.effectivePlan(base));
  expect(shapeKey(after)).not.toEqual(shapeKey(original));
  expect(vertexColor(after)).toEqual([1, 0, 1]);
  review.previewCompareMode = 'before';
  expect(vertexColor(scanShape(review.effectivePlan(base)))).toEqual(vertexColor(original));
  expect(review.apply(store)).toBe(true);
  expect(vertexColor(scanShape(store.plan))).toEqual([1, 0, 1]);
});
