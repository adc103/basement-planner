import {Matrix4,Quaternion,Vector3} from '@iwsdk/core';
import {floorSpaceState} from './floor-space.js';
import {debugLog} from './debug-report.js';

type AnchorFrame = XRFrame & { createAnchor?: (pose: XRRigidTransform, space: XRSpace) => Promise<XRAnchor> };
type Pose={position:{x:number;y:number;z:number};orientation:{x:number;y:number;z:number;w:number}};

const rel=new Matrix4(),placed=new Matrix4(),p=new Vector3(),q=new Quaternion(),s=new Vector3(),one=new Vector3(1,1,1);

/** An anchor at a pose given in the tracking space (null where anchors aren't available). */
export function createAnchorAt(frame:XRFrame,refSpace:XRReferenceSpace,pose:Pose):Promise<XRAnchor>|null{
  const f=frame as AnchorFrame;
  if(!f.createAnchor)return null;
  // Quest can't anchor relative to an unbounded space (or one offset from it):
  // createAnchor fails with "Anchor creation failed". Anchor relative to the
  // session's local-floor space instead, at the same place in the room.
  const lf=floorSpaceState.localFloor as XRReferenceSpace|null;
  if(lf&&lf!==refSpace){
    const origin=f.getPose(refSpace,lf); // the tracking space's origin, in local-floor
    if(origin){
      rel.fromArray(origin.transform.matrix);
      placed.compose(p.set(pose.position.x,pose.position.y,pose.position.z),
        q.set(pose.orientation.x,pose.orientation.y,pose.orientation.z,pose.orientation.w),one);
      rel.multiply(placed).decompose(p,q,s);
      debugLog.live.anchorSpace='local-floor';
      return f.createAnchor(new XRRigidTransform({x:p.x,y:p.y,z:p.z},{x:q.x,y:q.y,z:q.z,w:q.w}),lf);
    }
  }
  debugLog.live.anchorSpace='tracking space';
  return f.createAnchor(new XRRigidTransform(pose.position,pose.orientation),refSpace);
}
