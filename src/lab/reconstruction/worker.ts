import { RoomMap, type Point, type SceneSurface } from './room-map.js';
import type { DepthView } from '../depth-decode.js';
import type { MeasuredCorner } from './local-corner.js';
export interface FrameMessage { epoch:number; frame:DepthView; at:number; scene?:SceneSurface[]; meshCount?:number; aim?:Point }
export interface ResetMessage { epoch:number; reset:true }
let room=new RoomMap(), epoch=0;
let cached:{aim:Point;frames:number;corner:MeasuredCorner|null}|null=null;
const near=(a:Point,b:Point,r:number)=>Math.abs(a[1]-b[1])<.035&&Math.hypot(a[0]-b[0],a[2]-b[2])<r;
self.onmessage=(event:MessageEvent<FrameMessage|ResetMessage>)=>{
  const data=event.data;
  // Ignore stale results after a reset/undoing a tracking epoch.
  if(data.epoch<epoch)return;
  if('reset' in data){ room=new RoomMap();cached=null;epoch=data.epoch;return; }
  if(data.epoch!==epoch)cached=null;
  epoch=data.epoch;
  if(data.scene)room.setScene(data.scene,data.meshCount??0);
  const started=performance.now();
  const snapshot=room.add(data.frame,data.at);
  let corner:MeasuredCorner|null=null;
  if(data.aim){
    const matching=!!cached&&near(data.aim,cached.corner?.point??cached.aim,cached.corner ? .28 : .10);
    if(matching&&cached!.frames===snapshot.frames)corner=cached!.corner;
    else {
      const aim=matching&&cached?.corner?cached.corner.point:data.aim;
      corner=room.cornerAt(aim);
      cached={aim:data.aim,frames:snapshot.frames,corner};
    }
  }
  self.postMessage({epoch,at:data.at,snapshot,corner,ms:performance.now()-started});
};
