import {CylinderGeometry,Group,Mesh,MeshBasicMaterial,SphereGeometry,Vector3,type Object3D} from '@iwsdk/core';
import {planSpace,roomState} from '../app/plan-space.js';
import {interaction} from '../input/interaction-router.js';
import {surfaceProbe} from '../tools/surface-probe.js';
import {INCH_M} from '../core/units.js';
import {MeasurementEdit,type Measurement} from '../core/measurement.js';
import {DimensionHUD} from './dimension-hud.js';

const material=(color:number)=>new MeshBasicMaterial({color,toneMapped:false,transparent:true,depthTest:false,depthWrite:false});
const limit=17;

// One reusable pool for 16 perimeter points and an optional support handle.
// Positions use plan-local metres. All input comes from the shared room ray.
export class MeasurementPreview{
  private readonly root=new Group();
  private readonly hud=new DimensionHUD(5);
  private readonly dot=new SphereGeometry(.021,12,8);
  private readonly rod=new CylinderGeometry(.0035,.0035,1,8);
  private readonly colors={depth:material(0x55cfff),adjusted:material(0x50ebb0),fitted:material(0xffbe57)};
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
  private edit?:MeasurementEdit;
  private drag=-1;
  private hover=-1;
  revision=0;
  constructor(){
    this.root.name='AI ruler handles';
    this.hud.root.name='AI measurement labels';
    this.root.add(...this.lines,...this.handles,this.hud.root);
    this.root.visible=false;
    planSpace.add(this.root);
  }
  get active(){return !!this.edit&&this.epoch===roomState.alignmentEpoch;}
  get changed(){return this.active&&!!this.edit?.changed;}
  get count(){return this.edit?.shape.edges.length??0;}
  set(shape?:Measurement){
    this.edit=shape?new MeasurementEdit(shape):undefined;
    this.epoch=roomState.alignmentEpoch;
    this.drag=this.hover=-1;
    this.root.visible=false;
    this.hud.clearFrom(0);
    this.revision++;
    this.tenths.fill(-1);
    if(shape)this.sync();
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
    const {edges,evidence,height}=this.edit.shape;
    for(let i=0;i<edges.length;i++){
      const a=edges[i][0],b=edges[i][1],start=this.handles[a].position,end=this.handles[b].position;
      const line=this.lines[i],d=this.delta.subVectors(end,start).length();
      line.position.lerpVectors(start,end,.5);
      line.scale.y=d;
      if(d>0)line.quaternion.setFromUnitVectors(this.axis,this.delta.normalize());
      const adjusted=evidence[a]==='adjusted'||evidence[b]==='adjusted';
      line.material=adjusted?this.colors.adjusted:this.colors[evidence[a]];
      const n=Math.round(d/INCH_M*10);
      if(this.tenths[i]!==n){
        this.tenths[i]=n;
        this.labels[i]=(height?.bottom===b?'H ':'')+'≈ '+n/10+'″';
      }
    }
  }
  private nearest(){
    if(!this.edit||!interaction.roomPointerActive||interaction.selectBlocked)return -1;
    let best=.065,hit=-1;
    const ray=interaction.ray;
    for(let i=0;i<this.edit.shape.points.length;i++){
      const v=this.scratch.copy(this.handles[i].position).applyMatrix4(planSpace.matrixWorld).sub(ray.origin);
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
      const p=planSpace.worldToLocal(this.scratch.copy(surfaceProbe.p)),pos=this.handles[i].position;
      if(h?.bottom===i)pos.y=p.y;
      else pos.copy(p);
      if(h?.top===i){
        const foot=this.handles[h.bottom].position;
        foot.x=pos.x;foot.z=pos.z;
      }
      if(release&&this.edit.move(i,{x:pos.x/INCH_M,y:pos.z/INCH_M,z:pos.y/INCH_M}))this.revision++;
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
    this.edit!.undo();this.revision++;this.exit();
  }
  context(){return this.active?this.edit?.context():undefined;}
  update(visible:boolean,editing:boolean,head:Object3D){
    if(this.edit&&!this.active)this.set();
    this.root.visible=visible&&this.active;
    if(!this.root.visible||!this.edit)return;
    const {edges,height,points}=this.edit.shape;
    this.hover=editing?(this.drag>=0?this.drag:this.nearest()):-1;
    for(let i=0;i<points.length;i++)this.handles[i].scale.setScalar(i===this.hover?1.5:editing?1:.52);
    // Label incident spans first. Skip dense neighbours and keep all edges
    // visible even when there are more segments than available label slots.
    let n=0;
    for(let priority=0;priority<3;priority++)for(let i=0;i<edges.length;i++){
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
      if(clear)this.hud.show(count++,this.labels[i],p,.052);
    }
    this.hud.clearFrom(count);
    this.hud.updateScale(head);
  }
  dispose(){
    this.root.removeFromParent();this.hud.dispose();
    this.dot.dispose();this.rod.dispose();
    for(const m of Object.values(this.colors))m.dispose();
  }
}
