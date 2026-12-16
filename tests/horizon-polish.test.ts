import { expect,it,vi } from 'vitest';
import { Color, Group, Scene, Vector3, Quaternion, OrthographicCamera, Grabbed, XRLayerState, XRQuadLayer } from '@iwsdk/core';
import { formatModelSlug } from '../src/ui/settings-system';
import { floorDiffLabel, SpatialAIPresence } from '../src/ui/spatial-ai-presence';
import { nextRoomName } from '../src/core/rooms';
import { createPlanSession } from '../src/app/planSession';
import { IDENTITY } from '../src/core/alignment';
import { PanelPointerState, panelPointers } from '../src/input/panel-pointer';
import { PanelLayerCursors } from '../src/ui/panel-layer-cursors';
import { NativePanelLayersSystem } from '../src/ui/native-panel-layers';
import { interaction } from '../src/input/interaction-router';
import { setSharpTextLayers, sharpTextLayersEnabled } from '../src/app/panel-layer-preference';

it('formats provider model slugs and floor changes as human-readable labels',()=>{
  expect(formatModelSlug('anthropic/claude-sonnet-5.5')).toBe('Claude Sonnet 5.5');
  expect(formatModelSlug('openai/gpt-audio-mini')).toBe('GPT Audio Mini');
  expect(formatModelSlug('custom_model')).toBe('Custom Model');
  expect(['none','lvp','tile','carpet','concrete','epoxy'].map(f=>floorDiffLabel(f as Parameters<typeof floorDiffLabel>[0])))
    .toEqual(['Unfinished floor','LVP floor','Tile floor','Carpet floor','Concrete floor','Epoxy floor']);
});
it('auto-names enclosed rooms using the lowest unused number without modifying existing names',()=>{
  const rooms=[{name:'Room 1'},{name:'Room 3'},{name:'Workshop'}];
  expect(nextRoomName([])).toBe('Room 1');
  expect(nextRoomName(rooms)).toBe('Room 2');
  expect(nextRoomName([...rooms,{name:' room 2 '}])).toBe('Room 4');
  expect(rooms.map(r=>r.name)).toEqual(['Room 1','Room 3','Workshop']);
});
it('eases a reusable thinking beacon in and out, ripples and floats, and disposes all its resources',()=>{
  const {store,review}=createPlanSession({storage:null});
  const ctx={measureText:()=>({width:130}),clearRect:vi.fn(),beginPath(){},roundRect(){},fill(){},stroke(){},fillText(){}};
  const doc={createElement:vi.fn(()=>({width:0,height:0,getContext:()=>ctx}))} as unknown as Document;
  const presence=new SpatialAIPresence(doc);
  const meshes=[presence.ring,presence.ripple,presence.stem];
  const geometry=meshes.map(m=>m.geometry),materials=meshes.map(m=>m.material);
  const disposed=[...geometry.map(g=>vi.spyOn(g,'dispose')),...materials.map(m=>vi.spyOn(m,'dispose'))];
  const count=(doc.createElement as ReturnType<typeof vi.fn>).mock.calls.length;
  const update=(stage:string,now:number)=>presence.update(store.plan,review,IDENTITY,true,stage,false,now);
  presence.think({x:12,y:18,z:0});
  update('Thinking...',0);
  expect(presence.ring.material.opacity).toBe(0);
  update('Thinking...',100);const half=presence.ring.material.opacity;
  expect(half).toBeGreaterThan(0);expect(half).toBeLessThan(.4);
  update('Thinking...',200);expect(presence.ring.material.opacity).toBeGreaterThan(half);
  update('Thinking...',900);expect(presence.ripple.scale.x).toBeCloseTo(1.45);expect(presence.ripple.material.opacity).toBeCloseTo(.275);
  update('Thinking...',1799);expect(presence.ripple.scale.x).toBeCloseTo(1.9,2);expect(presence.ripple.material.opacity).toBeLessThan(.002);
  update('Thinking...',1800);expect(presence.ripple.scale.x).toBe(1);
  update('',1800);expect(presence.ring.visible).toBe(true);
  const initial=presence.ring.material.opacity;
  update('',1925);expect(presence.ring.material.opacity).toBeGreaterThan(0);expect(presence.ring.material.opacity).toBeLessThan(initial);
  update('',2050);expect(meshes.every(m=>!m.visible)).toBe(true);
  expect((doc.createElement as ReturnType<typeof vi.fn>).mock.calls.length).toBe(count);
  expect(meshes.map(m=>m.geometry)).toEqual(geometry);expect(meshes.map(m=>m.material)).toEqual(materials);
  presence.dispose();for(const spy of disposed)expect(spy).toHaveBeenCalledOnce();
});
it('keeps a compositor attached and follows the transform throughout an active native grab',()=>{
  const old=sharpTextLayersEnabled(),storage={setItem:vi.fn()};
  const panelObject=new Group(),layerObject=new Group(),root=new Group();panelObject.add(root);
  panelObject.position.set(.2,1.4,-1);
  const panel={object3D:panelObject,hasComponent:(c:unknown)=>c===Grabbed};
  let attached=false;
  const layer={object3D:layerObject,hasComponent:(c:unknown)=>attached&&c===XRQuadLayer,addComponent:vi.fn((_component:unknown,_value:unknown)=>{attached=true;}),removeComponent:vi.fn(()=>{attached=false;}),getValue:vi.fn(),setValue:vi.fn()};
  let dimensions=[700,500];
  const entry={id:'workspace',panel,root:Object.assign(root,{size:{peek:()=>dimensions}}),layer,camera:new OrthographicCamera(),width:0,height:0,painted:true,hiddenForEye:false,render:vi.fn()};
  const session={enabledFeatures:['layers'],renderState:{layers:[{}]}},space={};
  const system=Object.assign(Object.create(NativePanelLayersSystem.prototype),{entries:[entry],position:new Vector3(),orientation:new Quaternion(),scale:new Vector3(),offset:new Vector3(),failedSession:null});
  Object.defineProperty(system,'world',{value:{renderer:{xr:{getSession:()=>session,getReferenceSpace:()=>space,getBinding:()=>({createQuadLayer(){}})}}}});
  const prevPanel=interaction.gripPanel,prevHand=interaction.gripHand;
  try{
    setSharpTextLayers(true,storage);interaction.gripPanel=panelObject;interaction.gripHand='right';
    system.update();expect(layerObject.visible).toBe(true);expect(layer.addComponent).toHaveBeenCalledOnce();
    panelObject.position.set(.4,1.5,-1.3);system.update();
    expect(layerObject.position.toArray()).toEqual([.4,1.5,-1.301]);
    expect(layerObject.visible).toBe(true);expect(layer.removeComponent).not.toHaveBeenCalled();
    dimensions=[920,580];system.update();expect(layer.removeComponent).toHaveBeenCalledOnce();expect(layer.addComponent).toHaveBeenCalledTimes(2);expect(layer.addComponent.mock.calls.at(-1)?.[1]).toMatchObject({pixelWidth:2048});
  }finally{interaction.gripPanel=prevPanel;interaction.gripHand=prevHand;setSharpTextLayers(old,storage);}
});


it('hands off the moving wrist dock only after a native quad is active and freshly painted, and rebinds after floor-space changes',()=>{
  const old=sharpTextLayersEnabled(),storage={setItem:vi.fn()};
  const scene=new Scene(),menu=new Group(),root=Object.assign(new Group(),{size:{peek:()=>[420,300]}});
  menu.position.set(-.15,1.4,-.45);menu.scale.setScalar(.065);menu.add(root);scene.add(menu);
  const projection={};let native={};
  const session={enabledFeatures:['layers'],renderState:{layers:[projection]}};
  let space={};
  const renderer={xr:{enabled:true,isPresenting:true,getSession:()=>session,getReferenceSpace:()=>space,getBinding:()=>({createQuadLayer(){}})},
    getClearColor:(out:Color)=>out.set(0),getClearAlpha:()=>1,setClearColor:vi.fn(),autoClear:true,clear:vi.fn(),render:vi.fn()};
  const fallback={visible:true};
  const rightHit={object:root,pointOnFace:menu.position.clone(),distance:.45};
  const nativePointer={getIntersection:()=>rightHit};
  const rightPointer={getActiveKind:()=> 'ray',getActivePointer:()=>nativePointer,getPointer:()=>nativePointer};
  let attached=false;
  const quad=new Group(),values=new Map<string,unknown>();
  const layer={object3D:quad,hasComponent:(c:unknown)=>attached&&(c===XRQuadLayer||c===XRLayerState),
    getValue:(c:unknown,k:string)=>c===XRLayerState?(k==='xrLayer'?native:fallback):values.get(k),
    addComponent:vi.fn((_c:unknown,v:Record<string,unknown>)=>{
      // When IWSDK activates a quad synchronously it must already be at the wrist, never at the origin.
      expect(layer.object3D.position.x).toBeCloseTo(menu.position.x);
      expect(layer.object3D.position.y).toBeCloseTo(menu.position.y);
      expect(layer.object3D.position.z).toBeCloseTo(menu.position.z-.001);
      attached=true;native={};for(const [k,value] of Object.entries(v))values.set(k,value);
    }),
    removeComponent:vi.fn(()=>{attached=false;}),setValue:vi.fn((_c:unknown,k:string,v:unknown)=>values.set(k,v)),dispose:vi.fn()};
  const system=Object.assign(Object.create(NativePanelLayersSystem.prototype),{
    entries:[],position:new Vector3(),orientation:new Quaternion(),scale:new Vector3(),offset:new Vector3(),
    previousClear:new Color(),failedSession:null,referenceSpace:null,layerSession:null,cleanupFuncs:[],
  });
  Object.defineProperty(system,'world',{value:{renderer,scene,input:{xr:{multiPointers:{right:rightPointer}}},getSceneEntity:(id:string)=>id==='menu'?{object3D:menu}:undefined,
    getSceneObject:(id:string)=>id==='menu'?{getElementById:()=>root}:undefined,
    createTransformEntity:(object:Group)=>{layer.object3D=object;return layer;}}});
  const camera=new OrthographicCamera();
  const eyePass=(expected:boolean)=>{
    scene.onBeforeRender(renderer as never,scene,camera,null as never,null as never,null as never);
    expect(menu.visible).toBe(expected);
    scene.onAfterRender(renderer as never,scene,camera,null as never,null as never,null as never);
  };
  try{
    panelPointers.register('menu',{object3D:menu} as never);
    panelPointers.sample({right:rightPointer},true);
    system.init();setSharpTextLayers(true,storage);
    const entry=system.entries[0];expect(entry.id).toBe('menu');expect(layer.object3D.name).toBe('menu compositor');
    system.update();expect(layer.addComponent).toHaveBeenCalledOnce();
    // A queued layer and its empty SDK fallback texture do not replace live UI.
    entry.render();expect(fallback.visible).toBe(false);expect(renderer.render).not.toHaveBeenCalled();
    eyePass(true);
    session.renderState.layers.push(native);
    entry.render();expect(renderer.render).toHaveBeenCalledTimes(2);
    expect(renderer.render).toHaveBeenNthCalledWith(2,system.cursors.scene,entry.camera);
    expect(system.cursors.dots.right.visible).toBe(true);
    eyePass(false);expect(menu.visible).toBe(true);
    // An SDK frame which didn't draw (e.g. no subimage) cannot suppress the live panel.
    menu.position.x=-.25;system.update();eyePass(true);
    entry.render();eyePass(false);expect(layer.removeComponent).not.toHaveBeenCalled();
    // The floor leveller adopted a new offset reference space. Retire and re-create
    // instead of suppressing the panel using a quad bound to the old origin.
    const oldNative=native;space={};session.renderState.layers=[projection,oldNative];system.update();
    expect(layer.removeComponent).toHaveBeenCalledOnce();expect(layer.addComponent).toHaveBeenCalledTimes(2);expect(native).not.toBe(oldNative);
    entry.render();eyePass(true);
    session.renderState.layers.push(native);entry.render();eyePass(false);
    // Lower/raise: the quad stays allocated (IWSDK leaves it out of the session's layers while hidden);
    // the live panel shows until the compositor has it again, then goes sharp.
    menu.visible=false;system.update();expect(layer.removeComponent).toHaveBeenCalledOnce();eyePass(false);
    menu.visible=true;session.renderState.layers=[projection];system.update();
    expect(layer.addComponent).toHaveBeenCalledTimes(2);entry.render();eyePass(true);
    session.renderState.layers.push(native);entry.render();eyePass(false);
  }finally{for(const cleanup of system.cleanupFuncs)cleanup();panelPointers.clear();setSharpTextLayers(old,storage);}
});


it('projects the SDK ray hits of either hand onto only the hit native panel, without extra allocations',()=>{
  const cursors=new PanelLayerCursors(),tracker=new PanelPointerState(),panel=new Group(),child=new Group(),other=new Group();
  panel.add(child);panel.position.set(.3,1,-.5);panel.rotation.y=.6;panel.updateMatrixWorld(true);
  const camera=new OrthographicCamera(-.15,.15,.1,-.1,.01,5);
  camera.quaternion.copy(panel.quaternion);camera.position.set(0,0,1).applyQuaternion(panel.quaternion).add(panel.position);camera.updateMatrixWorld(true);
  const leftHit={object:child,pointOnFace:panel.localToWorld(new Vector3(-.03,.02,0)),distance:.5};
  const rightHit={object:child,pointOnFace:panel.localToWorld(new Vector3(.04,-.02,0)),distance:.65};
  let rightKind='ray';
  const leftPointer={getIntersection:()=>leftHit},rightPointer={getIntersection:()=>rightHit};
  const pointers={left:{getActiveKind:()=> 'ray',getActivePointer:()=>leftPointer,getPointer:()=>leftPointer},
    right:{getActiveKind:()=>rightKind,getActivePointer:()=>rightPointer,getPointer:()=>rightPointer}};
  tracker.register('keyboard',{object3D:panel} as never);
  // UIKit skips its render traversal for some interactive button/label nodes.
  child.visible=false;
  const sync=()=>{tracker.sample(pointers,true);return cursors.sync(panel,camera,tracker.hits);};
  const dot=cursors.dots.right,geometry=(dot.children[0] as import('@iwsdk/core').Mesh).geometry;
  const material=(dot.children[0] as import('@iwsdk/core').Mesh).material as import('@iwsdk/core').MeshBasicMaterial;
  const disposeGeometry=vi.spyOn(geometry,'dispose'),disposeMaterial=vi.spyOn(material,'dispose');
  try{
    expect(sync()).toBe(true);
    expect(cursors.dots.left.visible).toBe(true);expect(dot.visible).toBe(true);
    expect(tracker.hits.right.owner?.id).toBe('keyboard');
    expect(tracker.gripOwner(pointers.right)?.id).toBe('keyboard');
    expect(dot.position.distanceTo(rightHit.pointOnFace)).toBeLessThan(1e-8);
    expect(dot.quaternion.angleTo(camera.quaternion)).toBeLessThan(1e-7);
    tracker.register('menu', { object3D: panel } as never);
    expect(sync()).toBe(true);
    expect(tracker.hits.left.owner?.id).toBe('menu');
    expect(cursors.dots.left.visible).toBe(false);
    expect(dot.visible).toBe(true);
    tracker.register('keyboard', { object3D: panel } as never);
    leftHit.object=other;rightHit.pointOnFace.copy(panel.localToWorld(new Vector3(.3,0,0)));
    expect(sync()).toBe(false);
    expect(cursors.dots.left.visible).toBe(false);expect(dot.visible).toBe(false);
    rightHit.pointOnFace.copy(panel.position);rightKind='grab';
    expect(sync()).toBe(false);
    rightKind='touch';expect(sync()).toBe(true);
    rightKind='ray';expect(sync()).toBe(true);
    expect(cursors.dots.right).toBe(dot);expect((dot.children[0] as import('@iwsdk/core').Mesh).geometry).toBe(geometry);
  }finally{cursors.dispose();}
  expect(disposeGeometry).toHaveBeenCalledOnce();expect(disposeMaterial).toHaveBeenCalledOnce();
});
