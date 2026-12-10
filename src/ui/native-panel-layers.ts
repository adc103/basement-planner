import { Color, createSystem, Group, Hovered, Pressed, Grabbed, OrthographicCamera, Quaternion, Vector3, XRQuadLayer, type Entity, type UIKitMLAsset, type UIKit } from '@iwsdk/core';
import { interaction } from '../input/interaction-router.js';
import { loadSharpTextLayers, sharpTextLayersEnabled } from '../app/panel-layer-preference.js';

/** Require an actual projection-layer session, not just the presence of a global XR class. */
export function supportsPanelLayers(session: Pick<XRSession,'enabledFeatures'|'renderState'> | null | undefined, binding: {createQuadLayer?: unknown}|null|undefined): boolean {
  return !!session?.enabledFeatures?.includes('layers') && !session.renderState.baseLayer &&
    !!session.renderState.layers?.length && typeof binding?.createQuadLayer==='function';
}

interface PanelLayer {
  id:string; panel:Entity; root:UIKit.Component<any>; layer:Entity; camera:OrthographicCamera;
  width:number; height:number; painted:boolean; hiddenForEye:boolean; render:()=>void;
}

/** A rendered quad replaces, rather than overlays, the eye-buffer panel.
 * Keep the original live UI visible for input and restore it after the eye pass.
 * Interaction always uses the original depth-tested panel so the cursor/poke
 * indicator can appear in front of it. Compositor surfaces never accept input. */
export class NativePanelLayersSystem extends createSystem({}) {
  private readonly entries:PanelLayer[]=[];
  private readonly position=new Vector3();
  private readonly orientation=new Quaternion();
  private readonly scale=new Vector3();
  private readonly offset=new Vector3();
  private readonly previousClear=new Color();
  private failedSession:XRSession|null=null;
  init():void{
    loadSharpTextLayers();
    const renderer=this.world.renderer;
    for(const id of ['workspace','keyboard']){
      const panel=this.world.getSceneEntity(id);
      const asset=this.world.getSceneObject<UIKitMLAsset>(id);
      const root=asset?.getElementById(id+'-root');
      if(!panel?.object3D||!root)continue;
      const object=new Group();object.name=id+' compositor';object.visible=false;
      object.pointerEvents='none';
      const layer=this.world.createTransformEntity(object);
      const camera=new OrthographicCamera(-.5,.5,.5,-.5,.01,5);
      const entry:PanelLayer={id,panel,root,layer,camera,width:0,height:0,painted:false,hiddenForEye:false,render:()=>{}};
      entry.render=()=>{
        entry.painted=false;
        renderer.getClearColor(this.previousClear);
        const alpha=renderer.getClearAlpha(),autoClear=renderer.autoClear;
        try{
          // SDK supplies the layer target and camera mode. Explicitly erase
          // stale texels even if the panel is now hidden or being interacted with.
          renderer.setClearColor(0x000000,0);
          renderer.clear(true,true,true);
          renderer.autoClear=false;
          if(object.visible&&panel.object3D?.visible&&sharpTextLayersEnabled()&&!this.interacting(entry)){
            renderer.render(panel.object3D,camera);
            entry.painted=true;
          }
        }catch{
          // A failed layer render must not hide the working eye-buffer UI.
          this.failedSession=renderer.xr.getSession();
          object.visible=entry.painted=false;
          renderer.clear(true,true,true);
        }finally{
          renderer.autoClear=autoClear;
          renderer.setClearColor(this.previousClear,alpha);
        }
      };
      this.entries.push(entry);
    }
    const scene=this.world.scene,before=scene.onBeforeRender,after=scene.onAfterRender;
    // Scene hooks run only for the main eye-buffer render, not the offscreen
    // panel render. No material changes, alternate input hierarchies or
    // per-frame allocation; ray/poke tests see the live original panel.
    const hide:typeof before=(renderer,sc,camera,geometry,material,group)=>{
      before.call(scene,renderer,sc,camera,geometry,material,group);
      if(!renderer.xr.isPresenting||!sharpTextLayersEnabled())return;
      for(const entry of this.entries){
        if(entry.painted&&entry.layer.object3D?.visible&&entry.panel.object3D?.visible&&!this.interacting(entry)){
          entry.panel.object3D.visible=false;entry.hiddenForEye=true;
        }
      }
    };
    const restore:typeof after=(renderer,sc,camera,geometry,material,group)=>{
      this.restoreEyePanels();
      after.call(scene,renderer,sc,camera,geometry,material,group);
    };
    scene.onBeforeRender=hide;scene.onAfterRender=restore;
    this.cleanupFuncs.push(()=>{
      this.restoreEyePanels();
      if(scene.onBeforeRender===hide)scene.onBeforeRender=before;
      if(scene.onAfterRender===restore)scene.onAfterRender=after;
      for(const entry of this.entries){if(entry.layer.hasComponent(XRQuadLayer))entry.layer.removeComponent(XRQuadLayer);entry.layer.dispose();}
      this.entries.length=0;
    });
  }
  private restoreEyePanels():void{
    for(const entry of this.entries)if(entry.hiddenForEye){
      const panel=entry.panel.object3D;if(panel)panel.visible=true;entry.hiddenForEye=false;
    }
  }
  private interacting(e:PanelLayer):boolean{
    return interaction.hoveredPanel===e.id||interaction.gripPanel===e.panel.object3D||
      e.panel.hasComponent(Hovered)||e.panel.hasComponent(Pressed)||e.panel.hasComponent(Grabbed);
  }
  update():void{
    this.restoreEyePanels();
    const xr=this.world.renderer.xr, session=xr.getSession();
    if(!session)this.failedSession=null;
    const supported=sharpTextLayersEnabled()&&!!session&&session!==this.failedSession&&supportsPanelLayers(session,xr.getBinding());
    for(const e of this.entries){
      const panel=e.panel.object3D, object=e.layer.object3D;
      if(!panel||!object)continue;
      if(!supported||session===this.failedSession){
        if(e.layer.hasComponent(XRQuadLayer))e.layer.removeComponent(XRQuadLayer);
        object.visible=e.painted=false;continue;
      }
      const size=e.root.size.peek();
      if(!size||!size[0]||!size[1]||!panel.visible||this.interacting(e)){
        object.visible=e.painted=false;continue;
      }
      object.visible=true;
      e.root.getWorldPosition(this.position);e.root.getWorldQuaternion(this.orientation);panel.getWorldScale(this.scale);
      const width=size[0]*.01*this.scale.x,height=size[1]*.01*this.scale.y;
      if(!e.layer.hasComponent(XRQuadLayer)){
        try{e.layer.addComponent(XRQuadLayer,{width,height,pixelWidth:1536,pixelHeight:Math.min(1536,Math.max(1,Math.round(1536*height/width))),stencil:true,renderCallback:e.render});}
        catch{
          // Some runtimes advertise Layers but reject quad creation.
          this.failedSession=session;object.visible=e.painted=false;
          if(e.layer.hasComponent(XRQuadLayer))e.layer.removeComponent(XRQuadLayer);
          continue;
        }
      }
      if(e.width!==width||e.height!==height){
        e.width=width;e.height=height;
        e.layer.setValue(XRQuadLayer,'width',width);e.layer.setValue(XRQuadLayer,'height',height);
        e.camera.left=-width/2;e.camera.right=width/2;e.camera.top=height/2;e.camera.bottom=-height/2;e.camera.updateProjectionMatrix();
      }
      object.position.copy(this.position);object.quaternion.copy(this.orientation);
      this.offset.set(0,0,.001).applyQuaternion(this.orientation);object.position.add(this.offset);
      this.offset.set(0,0,1).applyQuaternion(this.orientation);e.camera.position.copy(this.position).add(this.offset);e.camera.quaternion.copy(this.orientation);e.camera.updateMatrixWorld();
    }
  }
}
