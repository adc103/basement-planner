import { createSystem, Group, OrthographicCamera, Quaternion, Vector3, XRQuadLayer, type Entity, type UIKitMLAsset, type UIKit } from '@iwsdk/core';

/** Require an actual projection-layer session, not just the presence of a global XR class. */
export function supportsPanelLayers(session: Pick<XRSession,'enabledFeatures'|'renderState'> | null | undefined, binding: {createQuadLayer?: unknown}|null|undefined): boolean {
  return !!session?.enabledFeatures?.includes('layers') && !session.renderState.baseLayer &&
    !!session.renderState.layers?.length && typeof binding?.createQuadLayer==='function';
}

/** Render the existing live UIKit document (pointer targets stay in the normal
 * scene) into a native compositor quad only on supported sessions. The same
 * document remains the eye-buffer fallback; no duplicate UI or event handlers. */
export class NativePanelLayersSystem extends createSystem({}) {
  private readonly entries: {panel:Entity; root:UIKit.Component<any>; layer:Entity; camera:OrthographicCamera; width:number;height:number; render:()=>void}[]=[];
  private readonly position=new Vector3();
  private readonly orientation=new Quaternion();
  private readonly scale=new Vector3();
  private readonly offset=new Vector3();
  private failedSession:XRSession|null=null;
  init():void{
    for(const id of ['workspace','keyboard']){
      const panel=this.world.getSceneEntity(id);
      const asset=this.world.getSceneObject<UIKitMLAsset>(id);
      const root=asset?.getElementById(id+'-root');
      if(!panel?.object3D||!root)continue;
      const object=new Group();object.name=id+' compositor';object.visible=false;
      const layer=this.world.createTransformEntity(object);
      const camera=new OrthographicCamera(-.5,.5,.5,-.5,.01,5);
      const render=()=>{ if(panel.object3D?.visible) this.world.renderer.render(panel.object3D,camera); };
      this.entries.push({panel,root,layer,camera,width:0,height:0,render});
    }
    this.cleanupFuncs.push(()=>{for(const entry of this.entries){if(entry.layer.hasComponent(XRQuadLayer))entry.layer.removeComponent(XRQuadLayer);entry.layer.dispose();}this.entries.length=0;});
  }
  update():void{
    const xr=this.world.renderer.xr, session=xr.getSession();
    if(!session)this.failedSession=null;
    const supported=!!session&&session!==this.failedSession&&supportsPanelLayers(session,xr.getBinding());
    for(const e of this.entries){
      const panel=e.panel.object3D, object=e.layer.object3D;
      if(!panel||!object)continue;
      if(!supported||session===this.failedSession){
        if(e.layer.hasComponent(XRQuadLayer))e.layer.removeComponent(XRQuadLayer);
        object.visible=false;continue;
      }
      const size=e.root.size.peek();if(!size||!size[0]||!size[1])continue;
      object.visible=panel.visible;
      if(!panel.visible)continue;
      e.root.getWorldPosition(this.position);e.root.getWorldQuaternion(this.orientation);panel.getWorldScale(this.scale);
      const width=size[0]*.01*this.scale.x,height=size[1]*.01*this.scale.y;
      if(!e.layer.hasComponent(XRQuadLayer)){
        try{e.layer.addComponent(XRQuadLayer,{width,height,pixelWidth:1536,pixelHeight:Math.min(1536,Math.round(1536*height/width)),stencil:true,renderCallback:e.render});}
        catch{
          // Some runtimes advertise Layers but reject quad creation. Revert
          // to the existing eye-buffer panel for the rest of this session.
          this.failedSession=session;object.visible=false;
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
