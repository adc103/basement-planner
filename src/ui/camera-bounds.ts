import { ROOM_COLOR } from './room-colors.js';
import { Box3,BufferAttribute,BufferGeometry,Group,LineBasicMaterial,LineSegments,Matrix4,Mesh,
  MeshBasicMaterial,Ray,DoubleSide,SphereGeometry,Vector3,XRMesh,type Entity,type Object3D } from '@iwsdk/core';
import { boxAxes } from '../core/scene-fusion.js';
import { touchedTable,planeData,readObjectBox,tableBounds } from '../capture/head-gaze.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { interaction } from '../input/interaction-router.js';
import type { DimensionHUD } from './dimension-hud.js';
import { INCH_M } from '../core/units.js';
import { spaceSetupView } from '../plan/space-setup.js';

// A small dotted reticle tangent to the live physical hit. Its outer
// dots are aiming feedback only. Never feed this geometry to measurement.
function surfaceDots(){
  const vertices:number[]=[];
  for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++){
    const d=Math.hypot(i,j);
    if(!d||d>4.25)continue;
    const x=i*.023,y=j*.023,r=.0048-.00045*d;
    for(let k=0;k<8;k++){
      const a=k*Math.PI/4,b=(k+1)*Math.PI/4;
      vertices.push(x,y,0,x+r*Math.cos(a),y+r*Math.sin(a),0,x+r*Math.cos(b),y+r*Math.sin(b),0);
    }
  }
  return new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(vertices),3));
}

function corners(){
  const vertices:number[]=[];
  for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,.5]){
    vertices.push(x,y,z,x*.74,y,z,x,y,z,x,y*.74,z,x,y,z,x,y,z*.74);
  }
  return new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(vertices),3));
}

// Only real bounded meshes qualify. Draw in world space, never on the
// uncalibrated wrist video. A foreground pointer hit vetoes a box behind it.
export class CameraBounds{
  readonly root=new Group();
  private readonly brackets=new LineSegments(corners(),new LineBasicMaterial({
    color:ROOM_COLOR.aligned,transparent:true,depthWrite:false,toneMapped:false}));
  private readonly axis=new Vector3(0,0,1);
  private readonly pulse=new Mesh(surfaceDots(),new MeshBasicMaterial({
    color:ROOM_COLOR.aligned,side:DoubleSide,depthWrite:false,transparent:true,toneMapped:false}));
  private readonly dot=new Mesh(new SphereGeometry(.009,10,6),new MeshBasicMaterial({color:ROOM_COLOR.aligned,toneMapped:false}));
  private readonly box=new Box3();
  private readonly ray=new Ray();
  private readonly origin=new Vector3();
  private readonly direction=new Vector3();
  private readonly inverse=new Matrix4();
  private readonly hit=new Vector3();
  private readonly labelAt=new Vector3();
  private readonly size=new Vector3();
  private readonly temp=new Vector3();
  private target?:Entity;
  private since=0;
  private next=0;
  private label='';
  private pointHeight=NaN;

  dotDraws=0;
  private pointText='';
  constructor(){
    this.root.name='Camera scan target';this.root.visible=false;
    this.pulse.name='Camera surface dots';
    this.pulse.onAfterRender=()=>{this.dotDraws++;};
    this.root.add(this.brackets,this.dot,this.pulse);
  }
  hide(){this.root.visible=false;this.target=undefined;this.next=0;}
  update(meshes:Iterable<Entity>,planes:Iterable<Entity>,head:Object3D,hud:DimensionHUD,flash:boolean,fullField=false){
    this.root.visible=interaction.roomPointerActive;
    if(!this.root.visible){hud.hide(0);this.hide();return;}
    const now=performance.now();
    this.dot.visible=surfaceProbe.hit;
    this.dot.scale.setScalar(flash?1.8:1);
    if(surfaceProbe.hit)this.dot.position.copy(surfaceProbe.p).addScaledVector(surfaceProbe.n,.008);
    this.pulse.visible=surfaceProbe.hit&&!fullField;
    if(surfaceProbe.hit){
      const phase=(now%1200)/1200;
      this.pulse.position.copy(this.dot.position);
      this.pulse.quaternion.setFromUnitVectors(this.axis,surfaceProbe.n);
      this.pulse.scale.setScalar(flash?1.15:1);
      this.pulse.material.opacity=flash?1:.8+.16*Math.cos(phase*2*Math.PI);
    }
    if(now>=this.next){
      this.next=now+125;
      head.getWorldPosition(this.origin);head.getWorldQuaternion(this.brackets.quaternion);
      this.direction.set(0,0,-1).applyQuaternion(this.brackets.quaternion);
      const comparePointer=surfaceProbe.hit&&this.temp.copy(surfaceProbe.p).sub(this.origin).normalize().dot(this.direction)>.997;
      let nearest=12,best:Entity|undefined;
      if(!spaceSetupView.hidden)for(const entity of meshes){
        const o=entity.object3D;
        if(!o||!readObjectBox(entity,this.box))continue;
        const label=entity.getValue(XRMesh,'semanticLabel')||'';
        if(/^(wall|wall_face|global|global_mesh|floor|ceiling|room)$/i.test(label))continue;

        o.updateWorldMatrix(true,false);
        this.inverse.copy(o.matrixWorld).invert();
        this.ray.origin.copy(this.origin).applyMatrix4(this.inverse);
        this.ray.direction.copy(this.direction).transformDirection(this.inverse);
        if(!this.ray.intersectBox(this.box,this.hit))continue;
        this.hit.applyMatrix4(o.matrixWorld);
        const d=this.hit.distanceTo(this.origin);
        if(!(d<nearest)||comparePointer&&Math.abs(d-this.origin.distanceTo(surfaceProbe.p))>.12)continue;
        best=entity;nearest=d;
      }
      let tabletop=false;
      if(!spaceSetupView.hidden)for(const entity of planes){
        const o=entity.object3D;
        if(!o||!tableBounds(planeData(entity),this.box))continue;
        o.updateWorldMatrix(true,false);
        this.inverse.copy(o.matrixWorld).invert();
        this.ray.origin.copy(this.origin).applyMatrix4(this.inverse);
        this.ray.direction.copy(this.direction).transformDirection(this.inverse);
        if(!this.ray.intersectBox(this.box,this.hit))continue;
        const d=this.hit.applyMatrix4(o.matrixWorld).distanceTo(this.origin);
        if(d>=nearest-.025||comparePointer&&Math.abs(d-this.origin.distanceTo(surfaceProbe.p))>.12)continue;
        nearest=d;best=entity;tabletop=true;
      }
      if(surfaceProbe.hit){
        const table=touchedTable(planes,surfaceProbe.p,this.box,this.inverse,this.hit);
        if(table){best=table;tabletop=true;}
      }
      if(this.target!==best){this.target=best;this.since=now;this.label='';}
      if(best){
        const o=best.object3D!;
        if(tabletop)tableBounds(planeData(best),this.box);
        else readObjectBox(best,this.box);
        this.box.getCenter(this.brackets.position).applyMatrix4(o.matrixWorld);
        o.getWorldQuaternion(this.brackets.quaternion);
        this.box.getSize(this.size).multiply(this.temp.setFromMatrixScale(o.matrixWorld));
        this.labelAt.copy(this.brackets.position);
        const [w,d,h]=boxAxes(o.matrixWorld.elements);
        this.labelAt.y+=this.size.getComponent(h)*.5+.09;
        if(!this.label&&tabletop)this.label='Top ≈ '+Math.round(this.size.getComponent(w)/INCH_M)+' × '+Math.round(this.size.getComponent(d)/INCH_M)+' in';
        if(!this.label)this.label='≈ '+Math.round(this.size.getComponent(w)/INCH_M)+' × '+Math.round(this.size.getComponent(d)/INCH_M)+' × '+Math.round(this.size.getComponent(h)/INCH_M)+' in';
      }
    }
    this.brackets.visible=!!this.target;
    if(!this.target){
      if(!surfaceProbe.hit){hud.hide(0);return;}
      const height=Math.round(surfaceProbe.p.y/INCH_M);
      if(height!==this.pointHeight){
        this.pointHeight=height;
        this.pointText='Point • '+height+'" above floor';
      }
      this.labelAt.copy(surfaceProbe.p);
      this.labelAt.y+=.075;
      hud.show(0,this.pointText,this.labelAt,.044);
      return;
    }
    const t=Math.min(1,(now-this.since)/180);
    this.brackets.material.opacity=flash?1:.85*t;
    this.brackets.scale.copy(this.size).multiplyScalar(flash?.98:1.01+.06*(1-t)*(1-t));
    if(t===1)hud.show(0,this.label,this.labelAt,.055);
    else hud.hide(0);
  }
  dispose(){
    this.pulse.geometry.dispose();this.pulse.material.dispose();
    this.root.removeFromParent();this.brackets.geometry.dispose();this.brackets.material.dispose();
    this.dot.geometry.dispose();this.dot.material.dispose();
  }
}
