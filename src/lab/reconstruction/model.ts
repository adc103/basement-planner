import { RoomMap, type Point, type SceneSurface, type RoomSnapshot } from './room-map.js';
import type { DepthView } from '../depth-decode.js';
import type { CornerFitTrace, MeasuredCorner } from './local-corner.js';

export interface QueryMessage { epoch:number; at:number; aim?:Point; scene?:SceneSurface[]; meshCount?:number }
export interface FrameMessage extends QueryMessage { frame:DepthView }
export interface ResetMessage { epoch:number; reset:true }
export interface ModelResponse { epoch:number; at:number; snapshot:RoomSnapshot; corner:MeasuredCorner|null; ms:number; accepted:boolean; usedAim:Point|null; cacheHit:boolean; fit:CornerFitTrace|null }
const near=(a:Point,b:Point,r:number)=>Math.abs(a[1]-b[1])<.035&&Math.hypot(a[0]-b[0],a[2]-b[2])<r;

/** Shared, deterministic worker state. The command-line replay runs this
 * exact implementation, including the same observation and query cache. */
export class WallModel {
  private room=new RoomMap();
  private epoch=0;
  private cached:{aim:Point;usedAim:Point;frames:number;corner:MeasuredCorner|null;fit:CornerFitTrace}|null=null;
  run(data:FrameMessage|QueryMessage|ResetMessage):ModelResponse|null{
    if(data.epoch<this.epoch)return null;
    if('reset' in data){this.room=new RoomMap();this.cached=null;this.epoch=data.epoch;return null;}
    if(data.epoch!==this.epoch)this.cached=null;
    this.epoch=data.epoch;
    const started=performance.now(),room=this.room;
    if(data.scene)room.setScene(data.scene,data.meshCount??0);
    const before=room.snapshot.frames,snapshot='frame' in data?room.add(data.frame,data.at):room.snapshot;
    let corner:MeasuredCorner|null=null,usedAim:Point|null=null,cacheHit=false,fit:CornerFitTrace|null=null;
    if(data.aim){
      const cached=this.cached,matching=!!cached&&near(data.aim,cached.aim,cached.corner ? .28 : .10);
      if(matching&&cached.frames===snapshot.frames){corner=cached.corner;usedAim=cached.usedAim;cacheHit=true;fit=cached.fit;}
      else{
        usedAim=matching&&cached.corner?cached.corner.point:data.aim;
        fit={attempts:[]};corner=room.cornerAt(usedAim,fit);
        this.cached={aim:data.aim,usedAim,frames:snapshot.frames,corner,fit};
      }
    }
    return {epoch:this.epoch,at:data.at,snapshot,corner,ms:performance.now()-started,accepted:snapshot.frames!==before,usedAim,cacheHit,fit};
  }
}
