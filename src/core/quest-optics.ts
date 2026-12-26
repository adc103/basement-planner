/** Only optical values are copied from the active video track. Never save device IDs. */
type XYZ={x:number;y:number;z:number};
type LensSettings=MediaTrackSettings & {
  resizeMode?:string;
  lensCalibration?:ArrayLike<number>;
  lensRotation?:XYZ & {w:number};
  lensTranslation?:XYZ;
};

export type QuestOptics={
  side:-1|1;
  // Column-major camera-to-viewer transform in metres, XR convention.
  cameraToViewer:number[];
  projection:[number,number,number,number];
  stream:[number,number];
};

/** Quest 3 4:3 stream only, after questProfile. The V4 sweep used
 * a 1728-square lens reference with a centered vertical crop.
 * getSettings() supplies the optics, not the reference crop or frame time.
 */
export function readOptics(settings:MediaTrackSettings,width:number,height:number,labelSide:-1|0|1):QuestOptics|undefined{
  const {lensCalibration:k,lensRotation:q,lensTranslation:t}=settings as LensSettings;
  if(!((width===1280&&height===960)||(width===640&&height===480))||
     settings.width!==width||settings.height!==height||settings.facingMode==='user'||
     (settings as LensSettings).resizeMode==='crop-and-scale'||!k||k.length<4||!q||!t)return;
  const [fx,fy,cx,cy,skew=0]=Array.from(k);
  if(![fx,fy,cx,cy,skew,q.x,q.y,q.z,q.w,t.x,t.y,t.z].every(Number.isFinite)||
     Math.abs(skew)>.01||fx<800||fx>1600||fy<800||fy>1600||
     Math.abs(cx-864)>120||Math.abs(cy-864)>120||
     Math.abs(t.x)<.015||Math.abs(t.x)>.06||Math.abs(t.y)>.08||t.z>=0||t.z<-.12)return;
  const side=t.x<0?-1:1;
  const size=Math.hypot(q.x,q.y,q.z,q.w);
  if((labelSide&&labelSide!==side)||Math.abs(size-1)>.01||Math.abs(q.x)<.95)return;
  // Invert the reported rotation, then convert optical (+Y down, +Z forward)
  // to WebXR (+Y up, -Z forward) by negating columns 1 and 2.
  const x=-q.x/size,y=-q.y/size,z=-q.z/size,w=q.w/size;
  const cameraToViewer=[
    1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y),0,
    -2*(x*y-w*z),2*(x*x+z*z)-1,-2*(y*z+w*x),0,
    -2*(x*z+w*y),-2*(y*z-w*x),2*(x*x+y*y)-1,0,
    t.x,t.y,t.z,1,
  ];
  return {side,cameraToViewer,stream:[width,height],
    projection:[2*fx/1728,2*fy/1296,1-2*cx/1728,2*(cy-216)/1296-1]};
}

export function opticalPose(viewer:number[],optics:QuestOptics){
  const m=optics.cameraToViewer;
  return Array.from({length:16},(_,i)=>{
    const row=i%4,col=i-row;
    return viewer[row]*m[col]+viewer[row+4]*m[col+1]+viewer[row+8]*m[col+2]+viewer[row+12]*m[col+3];
  });
}
