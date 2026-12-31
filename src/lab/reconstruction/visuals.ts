import {
  CanvasTexture, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial,
  PlaneGeometry, Quaternion, SRGBColorSpace, Vector3,
} from '@iwsdk/core';
import { Stroke } from '../stroke.js';
import { ROOM_COLOR } from '../../ui/room-colors.js';
import type { Wall } from './room-map.js';

const {aligned:MINT, warn:AMBER, pick:BLUE}=ROOM_COLOR;
export const length=(w:Wall)=>Math.hypot(w.a[0]-w.b[0],w.a[1]-w.b[1]);

/** Every edge is drawn at its measured 3D position. Dashed edges remain
 * explicitly unresolved, including the height of a partially seen wall. */
export class WallOutline {
  readonly root=new Group();
  private readonly fill=new Mesh(new PlaneGeometry(1,1),new MeshBasicMaterial({
    color:MINT,transparent:true,opacity:.07,depthTest:false,depthWrite:false,side:DoubleSide,toneMapped:false,
  }));
  private readonly edges=Array.from({length:4},()=>new Stroke(MINT,21));
  private readonly n=new Vector3();
  private readonly corners=Array.from({length:4},()=>new Vector3());
  private readonly m=new Matrix4();
  private readonly x=new Vector3();
  private readonly y=new Vector3();
  constructor(){
    this.fill.matrixAutoUpdate=false;this.fill.frustumCulled=false;this.fill.renderOrder=5;
    this.root.add(this.fill,...this.edges.map(s=>s.mesh));this.root.visible=false;
  }
  set(w:Wall|null, locked=false){
    this.root.visible=!!w;
    if(!w)return;
    const [a,b,c,d]=this.corners;
    a.set(w.a[0],w.bottom.y,w.a[1]); b.set(w.b[0],w.bottom.y,w.b[1]);
    c.set(w.b[0],w.top.y,w.b[1]); d.set(w.a[0],w.top.y,w.a[1]);
    this.n.set(w.n[0],0,w.n[1]);this.x.subVectors(b,a);this.y.subVectors(d,a);
    this.fill.matrix.copy(this.m.makeBasis(this.x,this.y,this.n).setPosition((a.x+c.x)/2,(a.y+c.y)/2,(a.z+c.z)/2));
    this.fill.matrixWorldNeedsUpdate=true;this.fill.material.color.setHex(locked?MINT:BLUE);
    this.fill.material.opacity=locked?.10:.055;
    const points=[a,b,c,d],known=[w.bottom.measured,w.ends[1].kind!=='observed',w.top.measured,w.ends[0].kind!=='observed'];
    for(let i=0;i<4;i++){
      const s=this.edges[i],verified=known[i];
      s.color(verified?MINT:AMBER)
        .set('dash',verified?0:.055).set('gap',verified?0:.035)
        .place(points[i],points[(i+1)%4],this.n,locked?.0035:.004);
    }
  }
  dispose(){this.root.removeFromParent();this.fill.geometry.dispose();this.fill.material.dispose();for(const s of this.edges)s.dispose();}
}

export type Action='undo'|'partial'|'view'|'done';
const actions:Action[]=['undo','partial','view','done'];
const WIDTH=.36,HEIGHT=.18;
export class RoomPanel {
  readonly canvas=document.createElement('canvas');
  readonly texture=new CanvasTexture(this.canvas);
  readonly mesh=new Mesh(new PlaneGeometry(WIDTH,HEIGHT),new MeshBasicMaterial({
    map:this.texture,transparent:true,depthTest:false,depthWrite:false,toneMapped:false,
  }));
  private readonly position=new Vector3();
  private readonly direction=new Vector3();
  private readonly inv=new Quaternion();
  private readonly origin=new Vector3();
  private readonly localRay=new Vector3();
  private readonly result:{t:number;action:Action|null}={t:0,action:null};
  private key='';
  private open=false;
  constructor(){
    this.canvas.width=1200;this.canvas.height=600;
    this.texture.colorSpace=SRGBColorSpace;this.texture.anisotropy=4;
    this.mesh.renderOrder=35;this.mesh.frustumCulled=false;
    this.mesh.visible=false;
  }
  place(head:Vector3,forward:Vector3,wrist:Vector3|null,dt:number,hold:boolean){
    const target=this.position;
    if(wrist){
      this.direction.copy(wrist).sub(head).normalize();
      this.open=forward.dot(this.direction)>(this.open?.53:.73);
      target.copy(wrist).setY(wrist.y+.13);
    }else{
      this.open=true;
      target.copy(head).addScaledVector(this.direction.set(forward.x,0,forward.z).normalize(),.70).setY(head.y-.34);
    }
    if(!this.mesh.visible)this.mesh.position.copy(target);
    else if(!hold)this.mesh.position.lerp(target,1-Math.exp(-dt*15));
    this.mesh.lookAt(head);
    this.mesh.visible=this.open;
  }
  /** Analytic plane hit, independent of model or depth; buttons have separate
   * actions. No per-frame raycaster result allocations. */
  hit(o:Vector3,d:Vector3):{t:number;action:Action|null}|null{
    if(!this.mesh.visible)return null;
    this.inv.copy(this.mesh.quaternion).invert();
    this.origin.copy(o).sub(this.mesh.position).applyQuaternion(this.inv);
    this.localRay.copy(d).applyQuaternion(this.inv);
    if(Math.abs(this.localRay.z)<.0001)return null;
    const t=-this.origin.z/this.localRay.z;
    if(t<0||t>2)return null;
    const x=(this.origin.x+t*this.localRay.x)/WIDTH+.5,y=.5-(this.origin.y+t*this.localRay.y)/HEIGHT;
    if(x<0||x>1||y<0||y>1)return null;
    const i=Math.floor(x*4);
    this.result.t=t;this.result.action=y>.70&&y<.955?actions[Math.min(3,i)]:null;return this.result;
  }
  draw(title:string,status:string,detail:string,view:string,selected:boolean,canUndo:boolean,over:Action|null){
    const key=[title,status,detail,view,selected,canUndo,over].join('|');
    if(key===this.key)return;this.key=key;
    const c=this.canvas.getContext('2d')!;
    c.clearRect(0,0,1200,600);c.beginPath();c.roundRect(4,4,1192,592,50);
    c.fillStyle='#111d20';c.fill();c.lineWidth=2;c.strokeStyle='#365c58';c.stroke();
    const text=(s:string,x:number,y:number,size:number,color:string,weight=500,max=1110)=>{
      c.font=weight+' '+size+'px system-ui,sans-serif';c.fillStyle=color;c.textBaseline='middle';c.fillText(s,x,y,max);
    };
    text(title,44,62,56,'#eafff7',650);text(status,44,163,44,'#bfeee2',550);text(detail,44,257,36,'#a5b9b8');
    c.strokeStyle='#314549';c.beginPath();c.moveTo(44,350);c.lineTo(1156,350);c.stroke();
    const names=[selected?'Cancel':'Undo','Add visible',view,'Done'];
    for(let i=0;i<4;i++){
      const x=i*300+12,disabled=i===0&&!selected&&!canUndo||i===1&&!selected;
      c.beginPath();c.roundRect(x,422,276,146,35);
      c.fillStyle=disabled?'#263538':over===actions[i]?'#356960':i===3?'#b9f6e5':'#2a4144';c.fill();
      c.textAlign='center';text(names[i],x+138,495,37,disabled?'#6e8685':i===3&&over!==actions[i]?'#142c28':'#f1fff9',600,250);c.textAlign='left';
    }
    this.texture.needsUpdate=true;
  }
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();this.texture.dispose();}
}
