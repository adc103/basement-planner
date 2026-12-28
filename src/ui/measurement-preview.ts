import { ROOM_COLOR } from './room-colors.js';
import { reducedMotion } from './motion-preference.js';
import {ObjectMemory} from '../core/object-memory.js';
import {OutlineCheck,perimeter} from '../core/outline-tracking.js';
import type {Frame} from '../core/photo-measure.js';
import {CylinderGeometry,Group,Matrix4,Mesh,MeshBasicMaterial,SphereGeometry,Vector3,type Object3D} from '@iwsdk/core';
import {appContext} from '../app/context.js';
import {debugLog} from '../app/debug-report.js';
import {lastDrift,notePin,pinCorrection,pinDrift,pinTracked} from '../capture/shot-pin.js';
import {keepPlacement,placement,type Placement} from '../capture/placement-log.js';
import type {PlanTransform} from '../core/alignment.js';
import {planSpace,roomState} from '../app/plan-space.js';
import {interaction} from '../input/interaction-router.js';
import {surfaceProbe} from '../tools/surface-probe.js';
import {INCH_M} from '../core/units.js';
import {MeasurementEdit,type Measurement} from '../core/measurement.js';
import {DimensionHUD} from './dimension-hud.js';

const material=(color:number)=>new MeshBasicMaterial({color,toneMapped:false,transparent:true,depthTest:false,depthWrite:false});
const limit=33;

// One reusable pool for 32 points or edges and an optional support handle.
// Positions use plan-local metres. All input comes from the shared room ray.
export class MeasurementPreview{
  private readonly root=new Group();
  // Holds the drawing at the real place its photo saw, whatever the plan's anchor does.
  private readonly pinned=new Group();
  private readonly shots=new WeakMap<MeasurementEdit,{frame:Frame;transform:PlanTransform}>();
  private why?:Placement['why'];
  private notedAt=0;
  private readonly noted=new Vector3();
  private readonly hud=new DimensionHUD(5);
  private readonly dot=new SphereGeometry(.021,12,8);
  private readonly rod=new CylinderGeometry(.0035,.0035,1,8);
  private readonly colors={depth:material(ROOM_COLOR.selected),adjusted:material(ROOM_COLOR.aligned),fitted:material(ROOM_COLOR.warn)};
  private readonly outline=material(ROOM_COLOR.aligned);
  private readonly guide=material(ROOM_COLOR.aligned);
  private readonly recent:MeasurementEdit[]=[];
  private started=-1;
  private readonly lengths=new Float32Array(limit);
  private readonly handles=Array.from({length:limit},()=>new Mesh(this.dot,this.colors.depth));
  private readonly lines=Array.from({length:limit},()=>new Mesh(this.rod,this.colors.depth));
  private readonly axis=new Vector3(0,1,0);
  private readonly delta=new Vector3();
  private readonly scratch=new Vector3();
  private readonly labels=Array<string>(limit).fill('');
  private readonly tenths=new Int32Array(limit).fill(-1);
  private readonly priority=new Int32Array(limit);
  private readonly anchors=Array.from({length:5},()=>new Vector3());
  private epoch=-1;
  private memory?:ObjectMemory;
  private check?:OutlineCheck;
  private readonly correction=new Vector3();
  private correctedAt=0;
  usePlan(id:string){
    let cache:Storage|undefined;
    try{cache=localStorage;}catch{ /* storage disabled */ }
    this.memory=id?new ObjectMemory(cache,id,()=>appContext().session.store.plan):undefined;
  }
  forget(){this.memory?.clear();this.reset();}
  get rechecking(){return this.active&&!!this.check&&!this.check.done&&!this.changed;}
  get recognized(){return this.edit?.recognized;}
  get refined(){return this.edit?.refined;}
  observe(frame:Frame){
    if(!this.rechecking||!this.edit||frame.epoch!==this.epoch||this.dragging)return;
    // Compare in the coordinates the drawing was measured in.
    const shot=this.shots.get(this.edit),drift=shot?.frame.pin&&lastDrift(shot.frame.pin);
    const seen=drift?{...frame,transform:shot!.transform,
      pose:new Matrix4().fromArray(frame.pose).premultiply(drift.clone().invert()).toArray()}:frame;
    const delta=this.check!.observe(seen,this.edit.shape);
    if(!delta)return;
    for(const p of this.edit.shape.points){p.x+=delta.x;p.y+=delta.y;p.z+=delta.z;}
    this.edit.refined=true;
    this.memory?.remember(this.edit);
    this.sync();
    this.correction.set(-delta.x,-delta.z,-delta.y).multiplyScalar(INCH_M);
    this.correctedAt=performance.now();
    this.revision++;
  }
  private edit?:MeasurementEdit;
  private drag=-1;
  private hover=-1;
  revision=0;
  constructor(){
    this.root.name='AI measurements';
    this.hud.root.name='AI measurement labels';
    this.root.add(...this.lines,...this.handles,this.hud.root);
    this.root.visible=false;
    this.pinned.matrixAutoUpdate=false;
    this.pinned.add(this.root);
    planSpace.add(this.pinned);
  }
  get bounds(){return this.active&&!!this.edit?.shape.bounds;}
  get active(){return !!this.edit&&this.epoch===roomState.alignmentEpoch;}
  get changed(){return this.active&&!!this.edit?.changed;}
  get count(){return this.edit?.shape.edges.length??0;}
  get subject(){return this.edit?.shape.subject;}
  get available(){return this.epoch===roomState.alignmentEpoch?this.recent.length:0;}
  reset(){
    this.recent.length=0;
    this.select();
  }
  /** A draft is shown while the answer is still being worked out: not remembered. */
  set(shape?:Measurement,frame?:Frame,draft=false){
    if(this.epoch!==roomState.alignmentEpoch)this.recent.length=0;
    const edit=shape?new MeasurementEdit(shape):undefined;
    if(edit&&frame)this.shots.set(edit,{frame,transform:{...frame.transform}});
    if(edit&&!draft){
      edit.recognized=this.memory?.restore(edit)??false;
      this.memory?.remember(edit);
      this.recent.unshift(edit);
      if(this.recent.length>5)this.recent.pop();
    }
    this.select(edit);
    this.why=draft?'draft':'shown';
    if(frame&&edit&&!draft&&!edit.shape.bounds&&!edit.changed&&perimeter(edit.shape)){
      this.check=new OutlineCheck();
      this.observe(frame);
    }
  }
  recall(){
    if(!this.available)return;
    const index=this.edit?this.recent.indexOf(this.edit):-1;
    this.select(this.recent[(index+1)%this.available]);
    this.why='recalled';
  }
  private select(edit?:MeasurementEdit){
    this.edit=edit;
    this.check=undefined;
    this.correction.setScalar(0);
    this.root.position.setScalar(0);
    this.started=-1;
    this.epoch=roomState.alignmentEpoch;
    this.drag=this.hover=-1;
    this.root.visible=false;
    this.hud.clearFrom(0);
    this.revision++;
    this.tenths.fill(-1);
    if(edit)this.sync();
  }
  private sync(){
    if(!this.edit)return;
    const {points,evidence,edges}=this.edit.shape;
    for(let i=0;i<limit;i++){
      const h=this.handles[i],p=points[i];
      h.visible=!!p;
      if(p){h.position.set(p.x,p.z,p.y).multiplyScalar(INCH_M);h.material=this.colors[evidence[i]];}
      this.lines[i].visible=i<edges.length;
    }
    this.layout();
  }
  private layout(){
    if(!this.edit)return;
    const {edges,height}=this.edit.shape;
    for(let i=0;i<edges.length;i++){
      const a=edges[i][0],b=edges[i][1],start=this.handles[a].position,end=this.handles[b].position;
      const line=this.lines[i],d=this.delta.subVectors(end,start).length();
      line.position.lerpVectors(start,end,.5);
      this.lengths[i]=d;
      line.scale.y=d;
      if(d>0)line.quaternion.setFromUnitVectors(this.axis,this.delta.normalize());

      const n=Math.round(d/INCH_M*10);
      if(this.tenths[i]!==n){
        this.tenths[i]=n;
        this.labels[i]=(height?.bottom===b?'H ':'')+'≈ '+n/10+'"';
      }
    }
  }
  private nearest(){
    if(!this.edit||!interaction.roomPointerActive||interaction.selectBlocked)return -1;
    let best=.065,hit=-1;
    const ray=interaction.ray;
    for(let i=0;i<this.edit.shape.points.length;i++){
      const v=this.scratch.copy(this.handles[i].position).applyMatrix4(this.pinned.matrixWorld).sub(ray.origin);
      const along=v.dot(ray.direction);
      if(along<=0)continue;
      const d=v.addScaledVector(ray.direction,-along).length();
      if(d<best){best=d;hit=i;}
    }
    return hit;
  }
  begin(){
    if(!this.active)return false;
    this.drag=this.nearest();
    return this.drag>=0;
  }
  get dragging(){return this.drag>=0;}
  adjust(release:boolean,blocked:boolean){
    if(!this.edit||this.drag<0)return;
    const i=this.drag,h=this.edit.shape.height;
    if(this.active&&surfaceProbe.hit&&interaction.roomPointerActive&&!blocked&&!interaction.selectBlocked){
      const p=this.pinned.worldToLocal(this.scratch.copy(surfaceProbe.p)),pos=this.handles[i].position;
      if(h?.bottom===i)pos.y=p.y;
      else pos.copy(p);
      if(h?.top===i){
        const foot=this.handles[h.bottom].position;
        foot.x=pos.x;foot.z=pos.z;
      }
      if(release&&this.edit.move(i,{x:pos.x/INCH_M,y:pos.z/INCH_M,z:pos.y/INCH_M})){
        this.check=undefined;
        this.memory?.remember(this.edit);
        this.revision++;
      }
      this.layout();
    }
    if(release)this.exit();
  }
  exit(){
    this.drag=this.hover=-1;
    this.sync();
  }
  undo(){
    if(!this.changed)return;
    this.edit!.undo();this.memory?.remember(this.edit!);this.revision++;this.exit();
  }
  context(){return this.active?this.edit?.context():undefined;}
  private follow(frame?:XRFrame,ref?:XRReferenceSpace|null){
    const shot=this.edit&&this.shots.get(this.edit),pin=shot?.frame.pin;
    const drift=pin&&pinDrift(pin,frame,ref);
    const m=this.pinned.matrix.identity();
    if(shot&&drift){
      const now=appContext().transform;
      pinCorrection(shot.transform,now,drift,m);
      notePin(pin!,shot.transform,now);
    }
    this.pinned.matrixWorldNeedsUpdate=true;
    this.pinned.updateWorldMatrix(true,true);
    if(shot&&frame&&ref)this.note(shot,frame,ref);
  }
  /** For the capture export: where the lines actually are, when that changes. */
  private note(shot:{frame:Frame;transform:PlanTransform},frame:XRFrame,ref:XRReferenceSpace){
    const shape=this.edit!.shape,pin=shot.frame.pin,now=performance.now();
    const first=this.scratch.copy(this.handles[0].position).applyMatrix4(this.pinned.matrixWorld);
    const why=this.why??(first.distanceTo(this.noted)>.5*INCH_M?'moved':now-this.notedAt>10000?'still':undefined);
    if(!why)return;
    this.why=undefined;this.notedAt=now;this.noted.copy(first);
    const entry=placement(why,shape,shot.transform,appContext().transform,this.pinned.matrixWorld,
      !pin?'none':pinTracked(pin)?pin:'not tracked',frame.getViewerPose?.(ref)?.views);
    if(surfaceProbe.hit&&interaction.roomPointerActive)
      entry.pointerM=surfaceProbe.p.toArray();
    keepPlacement(shot.frame.placed??=[],entry);
    debugLog.live.drawing=`${shape.subject??'spans'} ${why}, ${entry.roomOffsetIn} in from current plan anchor prediction`;
  }
  update(visible:boolean,editing:boolean,head:Object3D,frame?:XRFrame,ref?:XRReferenceSpace|null){
    if(this.recent.length&&!this.available)this.reset();
    this.root.visible=visible&&this.active;
    if(!this.root.visible||!this.edit)return;
    this.follow(frame,ref);
    const {edges,height,points}=this.edit.shape;
    this.hover=editing?(this.drag>=0?this.drag:this.nearest()):-1;
    const now=performance.now();
    if(this.started<0)this.started=now;
    const remaining=editing||reducedMotion()?0:Math.max(0,1-(now-this.correctedAt)/230);
    this.root.position.copy(this.correction).multiplyScalar(remaining*remaining);
    const elapsed=editing||reducedMotion()?500:now-this.started;
    const reveal=1-Math.pow(1-Math.min(1,elapsed/240),3);
    this.outline.opacity=.88*reveal;
    for(let i=0;i<points.length;i++){
      this.handles[i].visible=editing;
      if(editing)this.handles[i].scale.setScalar(i===this.hover?1.5:1);
    }
    for(let i=0;i<edges.length;i++){
      const a=edges[i][0],b=edges[i][1],sources=this.edit.shape.evidence;
      const adjusted=sources[a]==='adjusted'||sources[b]==='adjusted';
      this.lines[i].material=editing?this.colors[adjusted?'adjusted':sources[a]]:this.outline;
      this.lines[i].scale.y=this.lengths[i]*reveal;
    }
    // Use spare line slots for the three uprights and four base guides.
    // These are inferred bounds only, with no extra measurement handles.
    if(this.bounds&&height&&edges.length===5){
      this.guide.opacity=.38*reveal;
      const floor=this.handles[height.bottom].position.y;
      let slot=5;
      for(let i=0;i<4;i++){
        const a=this.handles[i].position,b=this.handles[(i+1)%4].position;
        const bottom=this.lines[slot++];
        bottom.visible=!editing;bottom.material=this.guide;
        bottom.position.lerpVectors(a,b,.5);bottom.position.y=floor;
        const d=this.delta.subVectors(b,a);d.y=0;
        bottom.scale.y=d.length()*reveal;
        if(d.lengthSq()>0)bottom.quaternion.setFromUnitVectors(this.axis,d.normalize());
        if(i===height.top)continue;
        const post=this.lines[slot++];
        post.visible=!editing;post.material=this.guide;
        post.position.copy(a);post.position.y=(a.y+floor)/2;
        post.scale.y=Math.abs(a.y-floor)*reveal;
        post.quaternion.identity();
      }
    }
    const fade=Math.max(0,Math.min(1,(elapsed-120)/200));
    // Label incident spans first. Skip dense neighbours and keep all edges
    // visible even when there are more segments than available label slots.
    let n=0;
    for(let priority=0;priority<3;priority++)for(let i=0;i<edges.length;i++){
      if(this.bounds&&!editing&&!this.changed&&(i===2||i===3))continue;
      const e=edges[i];
      const rank=e[0]===this.hover||e[1]===this.hover?0:e[1]===height?.bottom?1:2;
      if(rank===priority)this.priority[n++]=i;
    }
    let count=0;
    for(let j=0;j<n&&count<this.hud.capacity;j++){
      const i=this.priority[j],p=this.anchors[count].copy(this.lines[i].position);
      p.y+=edges[i][1]===height?.bottom?0:.065;
      let clear=true;
      for(let k=0;k<count;k++)if(this.anchors[k].distanceToSquared(p)<.048)clear=false;
      if(clear){
        p.y-=.022*(1-fade);
        this.hud.show(count,this.labels[i],p,.052);
        this.hud.setOpacity(count++,fade);
      }
    }
    this.hud.clearFrom(count);
    this.hud.updateScale(head);
  }
  dispose(){
    this.pinned.removeFromParent();this.hud.dispose();
    this.guide.dispose();this.outline.dispose();this.recent.length=0;
    this.dot.dispose();this.rod.dispose();
    for(const m of Object.values(this.colors))m.dispose();
  }
}
