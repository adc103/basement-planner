import { RoomMap, type SceneSurface } from './room-map.js';
import type { DepthView } from '../depth-decode.js';
export interface FrameMessage { epoch:number; frame:DepthView; at:number; scene?:SceneSurface[]; meshCount?:number }
export interface ResetMessage { epoch:number; reset:true }
let room=new RoomMap(), epoch=0;
self.onmessage=(event:MessageEvent<FrameMessage|ResetMessage>)=>{
  const data=event.data;
  // Ignore stale results after a reset/undoing a tracking epoch.
  if(data.epoch<epoch)return;
  if('reset' in data){ room=new RoomMap();epoch=data.epoch;return; }
  epoch=data.epoch;
  if(data.scene)room.setScene(data.scene,data.meshCount??0);
  const started=performance.now();
  const snapshot=room.add(data.frame,data.at);
  self.postMessage({epoch,at:data.at,snapshot,ms:performance.now()-started});
};
