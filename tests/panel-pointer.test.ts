import { Group, Vector3 } from '@iwsdk/core';
import { describe, expect, it } from 'vitest';
import { PanelPointerState, PANEL_IDS } from '../src/input/panel-pointer';

describe('unified native panel targeting',()=>{
  it('uses the authoritative SDK hit for renderless backgrounds, nested buttons and labels on every panel',()=>{
    const tracker=new PanelPointerState(),point=new Vector3(),nativeHit={object:new Group(),pointOnFace:point,distance:.5};
    const pointer={getIntersection:()=>nativeHit};
    const multi={getActiveKind:()=> 'ray',getActivePointer:()=>pointer,getPointer:()=>pointer};
    const record=tracker.hits.right,local=record.localPoint;
    for(const id of PANEL_IDS){
      const root=new Group(),button=new Group(),label=new Group();root.add(button);button.add(label);
      // IWSDK accepts these renderless UIKit nodes using semantic isVisible,
      // not Object3D.visible. They must not get filtered a second time.
      Object.assign(button,{visible:false,isVisible:{value:true},needsRenderTraversal:{value:false}});
      Object.assign(label,{visible:false,isVisible:{value:true},needsRenderTraversal:{value:false}});
      root.position.set(1,2,-3);root.updateMatrixWorld(true);
      tracker.register(id,{object3D:root} as never);
      point.set(1.1,2.2,-3);
      for(const target of [root,button,label]){
        nativeHit.object=target;tracker.sample({right:multi},true);
        expect(record.owner?.id).toBe(id);expect(record.target).toBe(target);
        expect(record.localPoint.x).toBeCloseTo(.1);expect(record.localPoint.y).toBeCloseTo(.2);
        expect(tracker.gripOwner(multi)?.id).toBe(id);
        expect(tracker.hits.right).toBe(record);expect(record.localPoint).toBe(local);
      }
      root.visible=false;tracker.sample({right:multi},true);expect(record.owner).toBeNull();
    }
    nativeHit.object=new Group();tracker.sample({right:multi},true);expect(record.owner).toBeNull();
    tracker.clear();
  });
  it('keeps both hand hits independent and clears state when XR visibility or pointer ownership ends',()=>{
    const tracker=new PanelPointerState(),menu=new Group(),keyboard=new Group();
    tracker.register('menu',{object3D:menu} as never);tracker.register('keyboard',{object3D:keyboard} as never);
    const make=(object:Group,kind:string)=>{const p={getIntersection:()=>({object,pointOnFace:new Vector3(),distance:.3})};return {getActiveKind:()=>kind,getActivePointer:()=>p,getPointer:()=>p};};
    const pointers={left:make(menu,'touch'),right:make(keyboard,'ray')};
    tracker.sample(pointers,true);expect(tracker.hits.left.owner?.id).toBe('menu');expect(tracker.hits.right.owner?.id).toBe('keyboard');
    tracker.sample(pointers,false);expect(tracker.hits.left.owner).toBeNull();expect(tracker.hits.right.owner).toBeNull();
    tracker.sample({right:make(keyboard,'grab')},true);expect(tracker.hits.right.owner).toBeNull();
  });
});
