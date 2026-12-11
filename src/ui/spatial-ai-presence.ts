import { Group, Mesh, MeshBasicMaterial, RingGeometry, DoubleSide, Vector3, type Object3D } from '@iwsdk/core';
import { DimensionHUD } from './dimension-hud.js';
import { SelectionVisuals, SELECTION_COLOR } from './selection-visuals.js';
import { elementAnchor, type Anchor } from '../core/aiSpatial.js';
import type { Plan } from '../core/plan.js';
import type { PlanTransform } from '../core/alignment.js';
import type { ProposalReview } from '../core/proposal.js';
import type { AIFocus } from '../ai/service.js';
import { INCH_M, formatLength } from '../core/units.js';

type Badge={anchor:Anchor;label:string};
/** All meshes, ribbons and HUD textures are allocated once, outside update. */
export class SpatialAIPresence {
  readonly root=new Group();
  readonly ring=new Mesh(new RingGeometry(.12,.14,48),new MeshBasicMaterial({color:0x46e2bc,transparent:true,opacity:.7,side:DoubleSide,depthWrite:false}));
  private readonly hud:DimensionHUD;
  private readonly visuals=Array.from({length:4},(_,i)=>new SelectionVisuals('AI focus '+i));
  private readonly pos=new Vector3();
  private target?:Anchor;
  private focus:readonly AIFocus[]=[];
  private focusBadges:(Badge|undefined)[]=[];
  private focusPlan?:Plan;
  private diffPlan?:Plan;
  private diffs:Badge[]=[];
  private readonly transform=new Vector3(Infinity,Infinity,Infinity);
  constructor(doc:Document=document){
    this.hud=new DimensionHUD(9,doc);
    this.root.name='AI spatial presence';this.ring.name='AI thinking anchor';this.ring.rotation.x=-Math.PI/2;this.ring.visible=false;
    this.root.add(this.hud.root,this.ring);for(const v of this.visuals)this.root.add(v.mesh);
  }
  get hasTarget():boolean{return !!this.target;}
  think(anchor:Anchor):void{this.target=anchor;}
  clearFocus():void{if(!this.focus.length)return;this.focus=[];this.focusBadges=[];this.focusPlan=undefined;for(let i=0;i<4;i++){this.visuals[i]!.hide();this.hud.hide(i+1);}}
  setFocus(focus:readonly AIFocus[]):void{this.clearFocus();this.focus=focus;this.focusPlan=undefined;}
  private world(t:PlanTransform,p:Anchor,height:number):Vector3{
    const c=Math.cos(t.theta),s=Math.sin(t.theta);
    return this.pos.set(t.tx+(p.x*c-p.y*s)*INCH_M,height,t.tz+(p.x*s+p.y*c)*INCH_M);
  }
  private rebuildDiffs(base:Plan,review:ProposalReview,after:Plan):void{
    this.diffs=[];
    const add=(kind:string,ids:Set<string>,before:readonly {id:string}[],next:readonly {id:string}[])=>{
      for(const id of ids){
        if(this.diffs.length>=4)return;
        const old=before.find(x=>x.id===id),item=next.find(x=>x.id===id);
        const anchor=elementAnchor(item?after:base,kind,id);if(!anchor)continue;
        let label=(old?item?'Changed ':'Removed ':'New ')+kind;
        if(kind==='fixture'){const f=after.fixtures.find(x=>x.id===id);if(f)label=(old?'Updated ':'New ')+(f.label||f.category);}
        if(kind==='wall'&&old&&item){const a=base.walls.find(x=>x.id===id)!,b=after.walls.find(x=>x.id===id)!;if(a.height!==b.height)label='Wall '+(b.height>a.height?'+':'−')+formatLength(Math.abs(b.height-a.height));}
        if(kind==='room'&&item){const r=after.rooms.find(x=>x.id===id)!;label=r.finish+' floor';}
        this.diffs.push({anchor,label:label.slice(0,48)});
      }
    };
    add('fixture',review.changedFixtures,base.fixtures,after.fixtures);
    add('wall',review.changedWalls,base.walls,after.walls);
    add('door',review.changedOpenings,base.openings,after.openings);
    add('cutout',review.changedCutouts,base.cutouts,after.cutouts);
    add('room',review.changedRooms,base.rooms,after.rooms);
    if(review.changedDefaultFloor&&this.diffs.length<4){
      const n=after.nodes[0];if(n)this.diffs.push({anchor:{x:n.x,y:n.y,z:0},label:after.settings.defaultFloorFinish+' floor'});
    }
  }
  update(base:Plan,review:ProposalReview,t:PlanTransform,visible:boolean,stage:string,dragging:boolean,now:number,head?:Object3D):void{
    this.root.visible=visible;
    if(!visible)return;
    const moved=this.transform.x!==t.theta||this.transform.y!==t.tx||this.transform.z!==t.tz;
    if(moved)this.transform.set(t.theta,t.tx,t.tz);
    this.ring.visible=!!stage&&!!this.target;
    if(this.ring.visible&&this.target){
      this.ring.position.copy(this.world(t,this.target,.012));const pulse=1+.12*Math.sin(now*.004);
      this.ring.scale.setScalar(pulse);this.ring.material.opacity=.55+.2*Math.sin(now*.004);
      this.hud.show(0,stage,this.world(t,this.target,Math.max(.22,this.target.z*INCH_M+.15)));
    }else this.hud.hide(0);
    if(this.focusPlan!==base){
      this.focusPlan=base;this.focusBadges=[];
      for(const f of this.focus){const anchor=elementAnchor(base,f.kind,f.id);this.focusBadges.push(anchor?{anchor,label:f.label||f.kind}:undefined);}
    }
    for(let i=0;i<4;i++){
      const f=this.focus[i],b=this.focusBadges[i];
      if(f&&b){this.visuals[i]!.show(base,t,f.kind,f.id,SELECTION_COLOR.snapped);this.hud.show(i+1,b.label,this.world(t,b.anchor,b.anchor.z*INCH_M+.12));}
      else{this.visuals[i]!.hide();this.hud.hide(i+1);}
    }
    const after=review.activeProposal&&review.previewCompareMode==='after'?review.previewPlan:null;
    if(after&&after!==this.diffPlan){this.diffPlan=after;this.rebuildDiffs(base,review,after);}
    if(!after){this.diffPlan=undefined;}
    for(let i=0;i<4;i++){
      const b=this.diffs[i];
      if(after&&!dragging&&b)this.hud.show(i+5,b.label,this.world(t,b.anchor,b.anchor.z*INCH_M+.22));
      else this.hud.hide(i+5);
    }
    if(head)this.hud.updateScale(head);
  }
  dispose():void{this.ring.geometry.dispose();this.ring.material.dispose();this.hud.dispose();for(const v of this.visuals)v.dispose();this.root.removeFromParent();}
}
