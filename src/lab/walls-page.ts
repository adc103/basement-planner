/** Wall Lab: live ceiling measurements, two deliberately selected corners. */
import {
  BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh,
  MeshBasicMaterial, PerspectiveCamera, Points, PointsMaterial, Quaternion, RingGeometry, Scene, SphereGeometry, DoubleSide,
  Vector3, WebGLRenderer,
} from '@iwsdk/core';
import { strToU8, zipSync, unzipSync } from 'fflate';
import { FloorLeveller, type FloorSpaceState, type LevelFrame, type LevelSession, type LevelSpace } from '../app/floor-level.js';
import { formatLength } from '../core/units.js';
import { feedback } from '../input/feedback.js';
import { DimensionHUD } from '../ui/dimension-hud.js';
import { ROOM_COLOR } from '../ui/room-colors.js';
import { decode, floorFit, type DepthView, type RawDepth } from './depth-decode.js';
import { DepthDots } from './depth-dots.js';
import { Inspection } from './depth-inspection.js';
import { takeDepth, depthReport, type DepthBinding } from './depth-source.js';
import { Beam } from './stroke.js';
import { WallOrigin } from './wall-origin.js';
import { RoomMap, type Point, type RoomSnapshot, type Wall } from './reconstruction/room-map.js';
import { CornerPlacement, cornerAtAim, sameWall, selectCorner, wallFromCorners } from './reconstruction/corner-wall.js';
import { SceneReader, type SceneData } from './reconstruction/scene-data.js';
import { RoomPanel, WallOutline, length, type Action } from './reconstruction/visuals.js';
import type { FrameMessage, QueryMessage, ModelResponse } from './reconstruction/worker.js';
import type { MeasuredCorner } from './reconstruction/local-corner.js';
import type { VisualRequest, VisualResponse } from './rgb-worker.js';
import { DiagnosticCamera } from './diagnostic-camera.js';
import { questCameraView, rgbJunction, luma, VisualCornerTrack } from './rgb-junction.js';
import { cornerDifference, project, projectSegment, type ImageContext, type ModelTrace, type RGBRecord } from './wall-diagnostics.js';

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=(s:string)=>{el('status').textContent=s;};
const feet=(m:number)=>formatLength(m/.0254,2);
const SIZE=320, CAPTURE_MS=160;
const modes=['Walls','Depth','Compare','Scene'] as const;
type Taken=RawDepth&{at:number;head:number[];tracking:WallOrigin['tracking'];roomFromBase:number[]};
type CaptureMeta={models?:ModelTrace[];rgb?:RGBRecord[];pictures:(Omit<Taken,'rgba'|'far'>&{start:number;far:string})[];report:{flip:boolean};walls?:Wall[];map?:RoomSnapshot};
let history:Taken[]=[], events:Record<string,unknown>[]=[], bytes=0;
let models:ModelTrace[]=[], rgb:RGBRecord[]=[], rgbFiles:Record<string,Uint8Array>={}, rgbBytes=0, rgbPending:Promise<void>|null=null;
let auxiliaryBytes=0;
const RGB_LIMIT=40*1024*1024;
const photoURL={value:''};
let finalWalls:Wall[]=[], result:RoomSnapshot=new RoomMap().snapshot;
let finalScene:SceneData={planes:[],mesh:[],meshCount:0};
let ended=false, trouble='';
const retain=(f:Taken,auxiliary=false)=>{
  if(history.some(q=>q.at===f.at))return;
  if(auxiliary&&auxiliaryBytes+f.rgba.length>20*1024*1024){depthReport.auxiliaryTruncated=true;return;}
  if(bytes+f.rgba.length>94*1024*1024){depthReport.truncated=true;return;}
  bytes+=f.rgba.length;if(auxiliary)auxiliaryBytes+=f.rgba.length;history.push(f);
};

function showResults(map:RoomSnapshot,walls:Wall[],recorded:Pick<Wall,'a'|'b'>[]=[]){
  el('result').hidden=false;el('recorded-legend').hidden=!recorded.length;
  el('summary').textContent=map.frames+' distinct observations · '+map.observed.length+' observed depth cells · '+walls.length+(recorded.length?' remeasured walls / '+recorded.length+' saved':' added walls')+' · '+map.scene.length+' scene planes · '+map.meshCount+' meshes';
  const canvas=el<HTMLCanvasElement>('map'),c=canvas.getContext('2d')!;
  const width=canvas.width,height=canvas.height;
  c.clearRect(0,0,width,height);c.fillStyle='#f3f7f5';c.fillRect(0,0,width,height);
  const points=map.observed.concat([...walls,...recorded].flatMap(w=>[w.a,w.b]));
  if(!points.length){c.fillStyle='#56706b';c.font='24px system-ui';c.fillText('No observed depth yet.',30,45);return;}
  const minX=Math.min(...points.map(p=>p[0]))-.45,minZ=Math.min(...points.map(p=>p[1]))-.45;
  const maxX=Math.max(...points.map(p=>p[0]))+.45,maxZ=Math.max(...points.map(p=>p[1]))+.45;
  const scale=Math.min((width-36)/(maxX-minX),(height-36)/(maxZ-minZ));
  const X=(x:number)=>(width-(maxX-minX)*scale)/2+(x-minX)*scale,Z=(z:number)=>(height-(maxZ-minZ)*scale)/2+(z-minZ)*scale;
  for(const h of map.horizontal)if(h.ceiling){
    c.fillStyle='#cfddd9';
    for(const p of h.points)c.fillRect(X(p[0])-1,Z(p[2])-1,2,2);
  }
  const draw=(w:Wall)=>{
    c.strokeStyle='#08785d';c.lineWidth=5;
    c.beginPath();c.moveTo(X(w.a[0]),Z(w.a[1]));c.lineTo(X(w.b[0]),Z(w.b[1]));c.stroke();
    for(const [i,p] of [w.a,w.b].entries()){
      c.fillStyle=w.ends[i].kind==='observed'?'#d07818':'#08785d';
      c.beginPath();c.arc(X(p[0]),Z(p[1]),5,0,Math.PI*2);c.fill();
    }
    c.font='600 18px system-ui';c.fillStyle='#193d36';c.textAlign='center';
    c.fillText(feet(length(w)),X((w.a[0]+w.b[0])/2+w.n[0]*.18),Z((w.a[1]+w.b[1])/2+w.n[1]*.18));
  };
  c.fillStyle='#9caaa5';
  for(const [x,z] of map.observed)c.fillRect(X(x)-1,Z(z)-1,3,3);
  c.strokeStyle='#56706b';c.lineWidth=2;c.setLineDash([6,5]);
  for(const w of recorded){c.beginPath();c.moveTo(X(w.a[0]),Z(w.a[1]));c.lineTo(X(w.b[0]),Z(w.b[1]));c.stroke();}
  c.setLineDash([]);
  for(const w of walls)draw(w);
  c.textAlign='left';
}

async function start(){
  const xr=navigator.xr;
  if(!xr||!(await xr.isSessionSupported('immersive-ar').catch(()=>false))){status('Open Wall Lab on your Quest.');return;}
  const startButton=el<HTMLButtonElement>('start');startButton.disabled=true;
  const requested=el<HTMLSelectElement>('space').value;
  const canvas=document.createElement('canvas');
  const gl=canvas.getContext('webgl2',{xrCompatible:true,alpha:true,antialias:true})!;
  const renderer=new WebGLRenderer({canvas,context:gl,alpha:true,antialias:true});renderer.xr.enabled=true;renderer.setClearAlpha(0);
  const optionalFeatures=['anchors','depth-sensing','hand-tracking','layers','plane-detection','mesh-detection','camera-access'];
  if(requested==='unbounded')optionalFeatures.push('unbounded');
  let session:XRSession;
  try{
    session=await xr.requestSession('immersive-ar',{
      requiredFeatures:['local-floor'],optionalFeatures,
      depthSensing:{usagePreference:['gpu-optimized','cpu-optimized'],dataFormatPreference:['float32','unsigned-short','luminance-alpha']},
    } as unknown as XRSessionInit);
  }catch(e){renderer.dispose();throw e;}
  const features=(session as unknown as {enabledFeatures?:string[]}).enabledFeatures??[];
  for(const key of Object.keys(depthReport))delete depthReport[key];
  Object.assign(depthReport,{engine:'room-map',placement:'user-confirmed-ceiling-corners',schema:3,build:'wall-lab-visual-junction-v3',clockOrigin:performance.timeOrigin,features,requested,active:features.includes('unbounded')?'unbounded':'local-floor',ua:navigator.userAgent,size:SIZE});
  renderer.xr.setReferenceSpaceType(depthReport.active as XRReferenceSpaceType);
  history=[];events=[];bytes=0;auxiliaryBytes=0;models=[];rgb=[];rgbFiles={};rgbBytes=0;rgbPending=null;
  el('photo-review').hidden=true;finalWalls=[];result=new RoomMap().snapshot;finalScene={planes:[],mesh:[],meshCount:0};ended=false;trouble='';
  const level:FloorSpaceState={ready:false,resets:0,session:null,localFloor:null};
  const leveller=new FloorLeveller({
    getReferenceSpace:()=>renderer.xr.getReferenceSpace() as unknown as LevelSpace|null,
    setReferenceSpace:space=>renderer.xr.setReferenceSpace(space as unknown as XRReferenceSpace),
    offset:(base,t)=>{const k=t as unknown as XRRigidTransform;return (base as unknown as XRReferenceSpace).getOffsetReferenceSpace(new XRRigidTransform(k.position,k.orientation)) as unknown as LevelSpace;},
    status:s=>{depthReport.space=s;},log:s=>console.info(s),
  },level);
  feedback.attach(session);feedback.unlock();session.addEventListener('selectstart',feedback.unlock);
  const began=performance.now(),since=()=>Math.round(performance.now()-began);
  const rgbCamera=new DiagnosticCamera(),pendingClicks:number[]=[];
  let lastRGB=-Infinity,clickId=0,modelRequest:QueryMessage|null=null,rgbErrors=0;
  const cameraBinding=()=> (renderer.xr as unknown as {getBinding():DepthBinding&{getCameraImage?(camera:{width:number;height:number}):WebGLTexture|null}|null}).getBinding();
  const scene=new Scene(),rig=new Group(),eye=new Group(),camera=new PerspectiveCamera(),walls=new Group(),diagnostics=new Group();
  rig.matrixAutoUpdate=false;rig.add(eye,camera);scene.add(rig,walls,diagnostics);
  const outline=new WallOutline();walls.add(outline.root);
  const committed:{wall:Wall;visual:WallOutline}[]=[];
  const panel=new RoomPanel();scene.add(panel.mesh);
  const hud=new DimensionHUD(1);scene.add(hud.root);
  const dot=new Mesh(new SphereGeometry(.011,16,10),new MeshBasicMaterial({color:ROOM_COLOR.pick,depthTest:false,depthWrite:false,toneMapped:false}));
  const beam=new Beam(32);dot.renderOrder=34;dot.visible=false;scene.add(dot,beam.mesh);
  const marker=(color:number,opacity:number)=>{
    const mesh=new Mesh(new RingGeometry(.021,.029,32),new MeshBasicMaterial({color,opacity,transparent:true,depthTest:false,depthWrite:false,toneMapped:false,side:DoubleSide}));
    mesh.renderOrder=33;mesh.visible=false;scene.add(mesh);return mesh;
  };
  const suggested=marker(ROOM_COLOR.aligned,1), confirmed=marker(ROOM_COLOR.aligned,1);
  const inspect=new Inspection('walls'),dots=new DepthDots(scene,SIZE);
  const cloudGeo=new BufferGeometry(),cloud=new Points(cloudGeo,new PointsMaterial({vertexColors:true,size:.016,sizeAttenuation:true,depthTest:false,transparent:true,opacity:.65}));
  const lineGeo=new BufferGeometry(),lines=new LineSegments(lineGeo,new LineBasicMaterial({color:0x97c7ff,transparent:true,opacity:.7,depthTest:false}));
  cloud.renderOrder=8;lines.renderOrder=9;diagnostics.add(cloud,lines);diagnostics.visible=false;
  let mode=0;
  const syncDiagnostics=()=>{
    if(mode!==3)return;
    const xyz:number[]=[],colors:number[]=[],seg:number[]=[];
    for(const p of finalScene.mesh){xyz.push(...p);colors.push(.15,.51,.9);}
    for(const h of result.horizontal)if(h.ceiling)for(const p of h.points){xyz.push(...p);colors.push(.92,.69,.15);}
    for(const s of finalScene.planes)for(let i=0;i<s.points.length;i++)seg.push(...s.points[i],...s.points[(i+1)%s.points.length]);
    // Release previous GPU attributes before rebinding a new diagnostic snapshot.
    cloudGeo.dispose();lineGeo.dispose();
    cloudGeo.setAttribute('position',new BufferAttribute(new Float32Array(xyz),3));cloudGeo.setAttribute('color',new BufferAttribute(new Float32Array(colors),3));cloudGeo.computeBoundingSphere();
    lineGeo.setAttribute('position',new BufferAttribute(new Float32Array(seg),3));lineGeo.computeBoundingSphere();
  };
  const changeView=()=>{
    mode=(mode+1)%modes.length;
    inspect.clear();inspect.display=mode===1||mode===2?'both':'walls';
    if(mode===2&&newest){inspect.reference=newest;inspect.mode='compare';events.push({at:since(),compare:latestAt});}
    diagnostics.visible=mode===3;
    if(mode===3)syncDiagnostics();
    if(newest)dots.refresh(inspect,newest,proposal);
  };

  const worker=new Worker(new URL('./reconstruction/worker.ts',import.meta.url),{type:'module'});
  const visionWorker=new Worker(new URL('./rgb-worker.ts',import.meta.url),{type:'module'});
  const visualTrack=new VisualCornerTrack();
  let visionAvailable=true,visionEnabled=false,visionBusy=false,visionPhoto:RGBRecord|null=null;
  // Small fixed pose ring at display rate, for the observed Quest video delay.
  const poseHistory=new Float64Array(32*16),poseTimes=new Float64Array(32);let poseCursor=0,poseCount=0;
  const exposurePose=(time:number)=>{
    let closest=Infinity,index=-1;
    for(let i=0;i<poseCount;i++){const d=Math.abs(poseTimes[i]-time);if(d<closest){closest=d;index=i;}}
    return index<0?eye.matrixWorld.toArray():Array.from(poseHistory.subarray(index*16,index*16+16));
  };
  visionWorker.onmessage=(e:MessageEvent<VisualResponse>)=>{
    visionBusy=false;const shot=visionPhoto;visionPhoto=null;
    if(!shot||ended||e.data.epoch!==epoch)return;
    const {observation,error}=e.data;shot.vision=observation;shot.visionIssue=error;shot.visionAppliedAt=since();
    if(observation)shot.visionCorner=visualTrack.add(shot.at,observation.point);
  };
  visionWorker.onerror=e=>{visionAvailable=visionEnabled=visionBusy=false;depthReport.visionIssue=e.message;if(visionPhoto)visionPhoto.visionIssue=e.message;};
  let modelBusy=false,modelFrame:Taken|null=null,lastModelCapture:Taken|null=null,newest:DepthView|null=null,lastCapture:Taken|null=null,latestAt=-Infinity;
  const placement=new CornerPlacement();
  const aimCorner:MeasuredCorner={point:[0,0,0],views:0,spread:0,normals:null,source:'aim'};
  let proposal:Wall|null=null,shown:Wall|null=null;
  let measuredCorner:MeasuredCorner|null=null,activeCorner:MeasuredCorner|null=null,cornerReady=false,cornerMismatch=false,reusing=false;
  let renderAt=-Infinity,viewCount=0,modelMs=0,modelAt=-Infinity;
  let origin:WallOrigin|null=null,epoch=0,restoring=false,aligned=false,reading=false;
  let flip:boolean|null=null,flipVotes=0,up=0,down=0,last=-1e9,sceneAt=-Infinity,sceneDirty=true;
  let pickedHand:'left'|'right'='right';
  const p=new Vector3(),o=new Vector3(),d=new Vector3(),q=new Quaternion(),head=new Vector3();
  const headQ=new Quaternion(),pastQ=new Quaternion(),pastPos=new Vector3(),capture=new Matrix4(),sensor=new Matrix4();
  const a:Point=[0,0,0],b:Point=[0,0,0],hit:Point=[0,0,0],eyePoint:Point=[0,0,0],ghost:Point=[0,0,0];
  const handSides:('left'|'right')[]=['left','right'];
  const controllers=[0,1].map(i=>{
    const c=renderer.xr.getController(i),grip=renderer.xr.getControllerGrip(i);c.visible=grip.visible=false;
    c.addEventListener('connected' as never,(e:{data:XRInputSource})=>{if(e.data.handedness!=='none')handSides[i]=e.data.handedness;});
    rig.add(c,grip);return c;
  });
  let hand=controllers[1],over:Action|null=null,panelHit=false,rayT:number|null=null;
  const selectedIndex=()=>handSides.indexOf(pickedHand);
  const notice=(s:string)=>{hint=s;hintUntil=performance.now()+2400;};
  let hint='',hintUntil=0;
  function show(w:Wall|null){
    if(w===shown)return;
    shown=w;outline.set(w);
    if(w){
      p.set((w.a[0]+w.b[0])/2,Math.max(w.bottom.y+.15,Math.min(w.top.y-.10,1.75)),(w.a[1]+w.b[1])/2);
      hud.show(0,(w.ready?'':'~ ')+feet(length(w)),p,.065);
    }else hud.hide(0);
  }
  function add(w:Wall){
    const visual=new WallOutline();visual.set(w,true);walls.add(visual.root);committed.push({wall:w,visual});
    finalWalls=committed.map(k=>k.wall);events.push({at:since(),commit:w,by:'corners'});
    proposal=null;show(null);
    feedback.emit('commit',pickedHand);notice('Wall added');
  }
  function action(id:Action|null){
    if(id==='done'){void session.end();return;}
    if(id==='view'){changeView();return;}
    if(id==='undo'){
      if(placement.cancel()){proposal=null;show(null);events.push({at:since(),cancel:true});}
      else {const previous=committed.pop();previous?.visual.dispose();finalWalls=committed.map(k=>k.wall);if(previous){placement.undo();events.push({at:since(),undo:true});}}
      hintUntil=0;feedback.emit('tap',pickedHand);
    }
  }
  /** The trigger confirms the visible point on the measured ceiling.
   * A nearby stable optical/depth corner is a snap, never a placement gate. */
  function point(){
    over=null;panelHit=false;rayT=null;cornerReady=false;cornerMismatch=false;activeCorner=null;reusing=false;
    if(!hand?.visible)return;
    hand.getWorldPosition(o);d.set(0,0,-1).applyQuaternion(hand.getWorldQuaternion(q));
    const menu=panel.hit(o,d);
    // Text is informational; only actual buttons intercept the corner ray.
    if(menu?.action){over=menu.action;panelHit=true;rayT=menu.t;return;}
    if(!aligned)return;
    o.toArray(a);d.toArray(b);rayT=placement.aim(result,a,b,hit);
    activeCorner=placement.pickConfirmed(a,b);
    if(activeCorner){
      reusing=true;
      const p=activeCorner.point;
      rayT=(p[0]-a[0])*b[0]+(p[1]-a[1])*b[1]+(p[2]-a[2])*b[2];
      hit[0]=a[0]+b[0]*rayT;hit[1]=a[1]+b[1]*rayT;hit[2]=a[2]+b[2]*rayT;
    }else if(rayT!==null){
      aimCorner.point[0]=hit[0];aimCorner.point[1]=hit[1];aimCorner.point[2]=hit[2];
      activeCorner=cornerAtAim(placement,aimCorner,visionEnabled?visualTrack.get(hit):measuredCorner,a,b,ghost);
    }
    if(activeCorner&&selectCorner(activeCorner.point,a,b,ghost)){
      cornerReady=placement.canSelect(activeCorner);cornerMismatch=!cornerReady;
    }
  }
  const trigger=(i:number)=>{
    pickedHand=handSides[i];hand=controllers[i];point();
    // Snapshot the reusable direct-aim measurement before the next XR frame.
    const selected=activeCorner?.source==='aim'?{...activeCorner,point:[...activeCorner.point] as Point}:activeCorner;
    const id=++clickId;
    pendingClicks.push(id);
    const click:Record<string,unknown>={at:since(),click:id,hand:pickedHand,epoch,aligned,tracking:origin?.tracking,modelAt,latestAt,
      head:eye.matrixWorld.toArray(),roomFromBase:rig.matrix.toArray(),rayOrigin:o.toArray(),rayDirection:d.toArray(),rayT,
      aim:rayT!==null&&!panelHit?[...hit]:null,marker:cornerReady?[...ghost]:null,measuredCorner,activeCorner:selected,first:placement.first,
      ready:cornerReady,mismatch:cornerMismatch,reused:reusing,preview:shown,panel:over,walls:finalWalls};
    events.push(click);
    if(lastCapture)retain(lastCapture);
    if(panelHit){click.outcome=over;action(over);return;}
    if(!aligned){click.outcome='tracking';notice('Wait for room tracking');return;}
    if(rayT===null){click.outcome='no-ceiling-hit';notice(placement.first?'Aim up at the second corner':'Look up to measure the ceiling');return;}
    if(!cornerReady||!selected){click.outcome=cornerMismatch?'wrong-wall':'no-measured-corner';notice(cornerMismatch?'Choose a different corner':'Aim at the upper corner');return;}
    if(lastModelCapture)retain(lastModelCapture);
    head.toArray(eyePoint);
    const second=!!placement.first;
    const wall=placement.confirm(selected,result,eyePoint);
    if(second&&!wall){click.outcome='invalid-second-corner';notice('Choose a different corner');return;}
    click.outcome=second?'wall-added':'first-corner';
    events.push({at:since(),click:id,frameAt:modelAt,corner:second?2:1,point:[...ghost],aim:[...hit],measurement:selected,reused:reusing,rayOrigin:[...a],rayDirection:[...b]});
    if(wall)add(wall);
    else {hintUntil=0;feedback.emit('tap',pickedHand);}
  };
  controllers.forEach((c,i)=>c.addEventListener('select' as never,()=>trigger(i)));
  worker.onmessage=(e:MessageEvent<ModelResponse>)=>{
    const f=modelFrame,request=modelRequest;modelBusy=false;modelFrame=null;modelRequest=null;
    const {snapshot,...response}=e.data,applied=!ended&&response.epoch===epoch;
    if(request)models.push({request,response:{...response,frames:snapshot.frames},applied});
    if(f)retain(f,!response.accepted);
    if(!applied)return;
    modelMs=response.ms;modelAt=response.at;lastModelCapture=f;result=snapshot;measuredCorner=response.corner;
    if(mode===3)syncDiagnostics();
  };
  worker.onerror=e=>{trouble='Reconstruction: '+e.message;modelBusy=false;modelFrame=null;};
  const reader=new SceneReader();
  let lastTime=performance.now(), labelAt=-Infinity, captureCount=0;
  function update(now:number,frame:XRFrame){
    const dt=Math.max(.001,Math.min(.1,(now-lastTime)/1000));lastTime=now;
    leveller.update(session as unknown as LevelSession,frame as unknown as LevelFrame);
    if(level.resets!==epoch){
      epoch=level.resets;visualTrack.reset();poseCount=poseCursor=0;restoring=true;aligned=false;newest=null;latestAt=-Infinity;proposal=null;measuredCorner=null;cornerReady=false;
      show(null);sceneDirty=true;sceneAt=-Infinity;
      events.push({at:since(),reset:epoch});
    }
    const base=renderer.xr.getReferenceSpace();
    if(!base)return;
    if(level.ready&&!origin){origin=new WallOrigin();origin.start(frame,(level.localFloor as unknown as XRReferenceSpace|null)??base);}
    const located=level.ready&&!!origin?.update(frame,base,restoring);
    if(located&&restoring){
      restoring=false;
      events.push({at:since(),restored:epoch,roomFromBase:origin!.roomFromBase.toArray()});
    }
    const viewer=frame.getViewerPose(base),view=viewer?.views[0];
    let depthShutter:number|null=null;
    aligned=located&&!!viewer&&origin?.tracking!=='lost'&&!viewer?.emulatedPosition;
    walls.visible=aligned;diagnostics.visible=aligned&&mode===3;
    if(!viewer||!view){dot.visible=false;beam.mesh.visible=false;suggested.visible=false;confirmed.visible=false;return;}
    if(origin)rig.matrix.copy(origin.roomFromBase);
    eye.matrix.fromArray(viewer.transform.matrix).decompose(eye.position,eye.quaternion,eye.scale);rig.updateMatrixWorld(true);
    eye.getWorldPosition(head);eye.getWorldQuaternion(headQ);
    panel.place(head,headQ);
    const angularRate=pastQ.angleTo(headQ)/dt,linearRate=pastPos.distanceTo(head)/dt;
    const steady=angularRate<1.45&&linearRate<1.2,visualSteady=angularRate<.35&&linearRate<.35;
    poseTimes[poseCursor]=since();poseHistory.set(eye.matrixWorld.elements,poseCursor*16);
    poseCursor=(poseCursor+1)%32;poseCount=Math.min(32,poseCount+1);
    pastQ.copy(headQ);pastPos.copy(head);
    if(aligned&&now-sceneAt>1400){
      sceneAt=now;
      try{finalScene=reader.read(frame,base,origin!.roomFromBase);sceneDirty=true;if(mode===3)syncDiagnostics();}catch(e){depthReport.sceneIssue=String(e);}
    }
    if(!rgbCamera.source)rgbCamera.initialize(view,cameraBinding());
    const canPhotograph=!rgbPending&&rgbCamera.ready&&rgbBytes<RGB_LIMIT;
    const photoDue=canPhotograph&&(pendingClicks.length>0||now-lastRGB>1000);
    const measure=aligned&&steady&&!reading&&now-last>CAPTURE_MS;
    // When the camera needs a shutter outside the normal steady-depth cadence,
    // copy the current depth for the ZIP only. Never add diagnostic-only
    // frames to the estimator or let them bypass its steady-view gate.
    if(measure||photoDue&&aligned&&!reading){
      if(measure)last=now;
      const at=since(),depthEvent:Record<string,unknown>={at,depthFrame:true,epoch,tracking:origin!.tracking,head:eye.matrixWorld.toArray(),roomFromBase:rig.matrix.toArray(),outcome:'no-depth'};
      events.push(depthEvent);
      let job:Promise<RawDepth>|null=null;
      // A denied/unavailable depth feature must not stop drawing feedback.
      try{
        if(!features.length||features.includes('depth-sensing'))
          job=takeDepth(gl,session,frame,view,(renderer.xr as unknown as {getBinding():DepthBinding|null}).getBinding(),SIZE);
      }catch(e){trouble='Depth: '+String(e);depthEvent.outcome='error';depthEvent.error=trouble;}
      if(job){
        depthEvent.outcome='reading';
        const token=epoch,pose=eye.matrixWorld.toArray(),tracking=origin!.tracking,clickShutter=pendingClicks.length>0;
        depthShutter=at;
        capture.copy(rig.matrix);reading=true;
        job.then(f=>{
          if(ended||token!==epoch){depthEvent.outcome='discarded-tracking';return;}
          sensor.fromArray(f.pose).premultiply(capture).toArray(f.pose);
          lastCapture={...f,at,head:pose,tracking,roomFromBase:capture.toArray()};captureCount++;
          Object.assign(depthEvent,{pose:f.pose,projection:f.projection,calibration:f.calibration});
          if(clickShutter)retain(lastCapture);
          if(!measure){depthEvent.outcome='rgb-pair';retain(lastCapture,!clickShutter);return;}
          // CPU readback is packed top-first; actual Quest GPU captures
          // are bottom-first. Check initial frames against the physical floor.
          if(flip===null){
            retain(lastCapture,true);
            up+=floorFit(decode(f,false));down+=floorFit(decode(f,true));flipVotes++;
            if(flipVotes>=3){flip=Math.abs(up-down)>.12?down>up:session.depthUsage==='gpu-optimized';depthReport.flip=flip;depthReport.upVotes=up;depthReport.downVotes=down;}
          }
          if(flip===null){depthEvent.outcome='orientation-calibration';return;}
          newest=decode(f,flip);latestAt=at;
          if(mode===1||mode===2)dots.refresh(inspect,newest,proposal??finalWalls.at(-1)??null);
          // Drop redundant reconstruction jobs while the worker is busy.
          // The last measured ceiling remains in the anchored room frame.
          if(!modelBusy){
            depthEvent.outcome='worker-query';
            modelBusy=true;modelFrame=lastCapture;
            const message:FrameMessage={epoch,frame:newest,at};
            if(aligned&&!panelHit&&!reusing&&rayT!==null)message.aim=[...hit];
            if(sceneDirty){message.scene=finalScene.planes;message.meshCount=finalScene.meshCount;sceneDirty=false;}
            const {frame:_frame,...request}=message;modelRequest=request;
            worker.postMessage(message);
          }else {depthEvent.outcome='worker-busy';retain(lastCapture,true);}
        }).catch(e=>{trouble=String(e);depthEvent.outcome='error';depthEvent.error=trouble;}).finally(()=>{reading=false;});
      }
    }
    if(!hand.visible){const i=selectedIndex();hand=controllers[i]?.visible?controllers[i]:controllers.find(c=>c.visible)??hand;}
    point();
    const fresh=since()-latestAt<550;
    beam.mesh.visible=false;dot.visible=false;suggested.visible=false;confirmed.visible=false;
    const aimed=rayT!==null&&!panelHit;
    if(hand.visible){
      beam.mesh.position.copy(o);beam.mesh.quaternion.copy(q);beam.show(rayT??1.3,.82,aimed?ROOM_COLOR.pick:0xffffff);
      if(aimed&&cornerReady){
        dot.position.set(ghost[0],ghost[1],ghost[2]);dot.visible=true;
        suggested.position.copy(dot.position);suggested.quaternion.copy(headQ);suggested.material.color.setHex(activeCorner?.source==='aim'?ROOM_COLOR.warn:ROOM_COLOR.aligned);suggested.visible=true;
      }
    }
    if(aligned&&placement.first){
      confirmed.position.set(...placement.first);confirmed.quaternion.copy(headQ);confirmed.visible=true;
    }
    if(now-renderAt>100){
      renderAt=now;head.toArray(eyePoint);
      proposal=aligned&&aimed&&cornerReady&&activeCorner?placement.preview(activeCorner,eyePoint):null;
      show(proposal);
    }
    // Take the RGB shutter during the same XR animation frame as depth, plus
    // every click and occasional frames even when depth/worker is unavailable.
    if(!rgbPending&&rgbCamera.ready&&(depthShutter!==null||pendingClicks.length||now-lastRGB>1000)){
      if(rgbBytes>=RGB_LIMIT)depthReport.rgbTruncated=true;
      else {
        const clicks=pendingClicks.splice(0);
        const context:ImageContext={at:depthShutter??since(),xrTime:now,head:eye.matrixWorld.toArray(),roomFromBase:rig.matrix.toArray(),
          views:viewer.views.map(v=>({eye:v.eye,pose:sensor.fromArray(v.transform.matrix).premultiply(rig.matrix).toArray(),projection:Array.from(v.projectionMatrix)})),
          epoch,tracking:origin?.tracking??'starting',aligned,depthAt:depthShutter,modelAt:Number.isFinite(modelAt)?modelAt:null,
          clicks,aim:aligned&&aimed&&!reusing?[...hit]:null,marker:cornerReady&&aimed?[...ghost]:null,markerSource:cornerReady&&aimed?(reusing?'existing':activeCorner?.source??'depth'):null,markerAt:cornerReady&&aimed?activeCorner?.observedAt??null:null,first:placement.first,preview:shown,walls:finalWalls};
        const visualAim=context.aim??null;
        const delayedHead=exposurePose(context.at-70);
        const job=rgbCamera.take(gl,view,cameraBinding());
        if(job){
          lastRGB=now;
          rgbPending=job.then(({bytes:jpeg,...info})=>{
            if(rgbBytes+jpeg.length>RGB_LIMIT){depthReport.rgbTruncated=true;return;}
            const file='rgb/'+String(rgb.length+1).padStart(6,'0')+'.jpg';
            const shot:RGBRecord={...context,...info,file};
            const cameraView=info.registration==='xr-view'?context.views.find(v=>v.eye===info.eye):questCameraView(rgbCamera.settings,delayedHead,info.width,info.height);
            if(cameraView){shot.cameraView=cameraView;visionEnabled=visionAvailable;}
            shot.visionState=!cameraView||!visionAvailable?'uncalibrated':!visualAim?'no-aim':!visualSteady?'moving':visionBusy?'worker-busy':'submitted';
            if(visionAvailable&&cameraView&&visualAim&&visualSteady&&!visionBusy&&!ended){
              shot.visionAim=visualAim;visionPhoto=shot;visionBusy=true;
              visionWorker.postMessage({at:shot.at,epoch:shot.epoch,jpeg,view:cameraView,aim:visualAim} satisfies VisualRequest);
            }
            rgbFiles[file]=jpeg;rgbBytes+=jpeg.length;rgb.push(shot);
          }).catch(e=>{rgbErrors++;events.push({at:context.at,rgbError:String(e),clicks});}).finally(()=>{rgbPending=null;});
        }else pendingClicks.unshift(...clicks);
      }
    }
    if(!aligned)hud.hide(0);else hud.updateScale(eye,dt);
    dots.show(inspect,aligned,fresh);
    if(now-labelAt>180){
      labelAt=now;
      const measured=result.horizontal.some(h=>h.ceiling&&h.points.length>=20);
      const direct=activeCorner?.source==='aim'&&!reusing;
      const label=now<hintUntil?hint:!level.ready?'Establishing floor tracking':!aligned?'Restoring room tracking':trouble&&!measured?'Measurement error · download a recording':placement.first
        ?cornerReady?(direct?'Set second corner':'Select second corner'):cornerMismatch?'Choose the other end of this wall':'Measure second corner'
        :!measured?(features.length&&!features.includes('depth-sensing')?'Allow spatial data and restart':'Look up · measuring ceiling depth'):cornerReady?(direct?'Set first corner':'Select first ceiling corner'):'Aim at an upper corner';
      const detail=proposal?feet(length(proposal))+(direct?' · aimed · pull trigger':' · snapped · pull trigger'):cornerReady?(reusing?'Existing corner · pull trigger':direct?'Aim dot at the corner · pull trigger':'Snapped corner · pull trigger'):measured?'Aim at the ceiling corner':'Look toward an exposed ceiling';
      panel.draw('Wall Lab   ·   '+committed.length+' added   ·   '+(rgb.length?'RGB '+rgb.length:rgbCamera.state.startsWith('RGB unavailable')||rgbCamera.state.startsWith('RGB capture error')?'RGB off':'RGB …'),mode===2?'Compare · move and check the frozen points':label,mode===3?'Gold · live ceiling   /   Blue · saved scene':detail,modes[mode],!!placement.first,committed.length>0,over);
      viewCount=result.frames;
    }
  }
  panel.draw('Wall Lab · 0 added','Starting mixed reality','Waiting for headset tracking','Walls',false,false,null);
  renderer.setAnimationLoop((now,frame)=>{
    if(!frame||ended)return;
    try{update(now,frame);}
    finally{
      // Render every XR frame, including while depth/room tracking initializes.
      renderer.render(scene,camera);
    }
  });
  session.addEventListener('end',async()=>{
    ended=true;renderer.setAnimationLoop(null);worker.terminate();visionWorker.terminate();
    await rgbPending;rgbCamera.stop();
    origin?.dispose();leveller.update(null,null);
    session.removeEventListener('selectstart',feedback.unlock);feedback.dispose();
    for(const c of controllers)c.removeFromParent();
    outline.dispose();for(const w of committed)w.visual.dispose();
    panel.dispose();hud.dispose();dots.dispose();beam.mesh.material.dispose();dot.geometry.dispose();dot.material.dispose();
    for(const m of [suggested,confirmed]){m.geometry.dispose();m.material.dispose();}
    cloudGeo.dispose();cloud.material.dispose();lineGeo.dispose();lines.material.dispose();renderer.dispose();
    Object.assign(depthReport,{captureCount,viewCount,modelMs,trouble,rgb:{source:rgbCamera.source,status:rgbCamera.state,rawCameraIssue:rgbCamera.rawCameraIssue,settings:rgbCamera.settings,count:rgb.length,bytes:rgbBytes,errors:rgbErrors,unphotographedClicks:events.filter(e=>typeof e.click==='number'&&e.outcome&&!rgb.some(p=>p.clicks.includes(e.click as number))).map(e=>e.click)},discardedPendingModel:modelRequest,clock:'milliseconds since session start; XR time and video timestamps are separate clocks',depthEncoding:'RGBA8 millimeters (RG), raw 16-bit value where available (BA), resampled to at most 320×320'});
    showResults(result,finalWalls);el<HTMLButtonElement>('download').disabled=false;startButton.disabled=false;status('Session finished · '+rgb.length+' RGB images · '+history.length+' depth frames. '+rgbCamera.state+'. '+(trouble?trouble+'. ':'')+'Download the recording.');
    reviewPhotos(rgb,rgbFiles,history,flip??false,events,rgbCamera.settings,models,finalWalls);
  },{once:true});
  await renderer.xr.setSession(session);status('');
}

type ReviewDepth=RawDepth&{at:number};
function reviewPhotos(photos:RGBRecord[],files:Record<string,Uint8Array>,depth:ReviewDepth[],flip:boolean,clickEvents:Record<string,unknown>[],cameraSettings?:Record<string,unknown>|null,traces:ModelTrace[]=[],completedWalls:Wall[]=[]){
  const review=el('photo-review'),slider=el<HTMLInputElement>('photo-index'),canvas=el<HTMLCanvasElement>('photo'),caption=el('photo-caption');
  const depthCanvas=el<HTMLCanvasElement>('photo-depth'),depthCaption=el('photo-depth-caption');
  if(photoURL.value){URL.revokeObjectURL(photoURL.value);photoURL.value='';}
  review.hidden=!photos.length;
  if(!photos.length)return;
  const frames=new Map(depth.map(f=>[f.at,f]));
  const queries=new Map(traces.map(t=>[t.request.at,t.request]));
  // Quest video frames arrive after the actual exposure: the recording's
  // visual consistency is best around 60–80 ms. This is an approximate
  // replay alignment, explicitly not a hardware exposure timestamp.
  const headAt=(shot:RGBRecord)=>{
    const at=shot.at-70,index=photos.findIndex(p=>p.at>=at);
    if(index<1)return shot.head;
    const a=photos[index-1],b=photos[index];
    if(a.epoch!==shot.epoch||b.epoch!==shot.epoch||b.at-a.at>400)return shot.head;
    const t=Math.max(0,Math.min(1,(at-a.at)/(b.at-a.at)));
    const ma=new Matrix4().fromArray(a.head),mb=new Matrix4().fromArray(b.head);
    const qa=new Quaternion().setFromRotationMatrix(ma).slerp(new Quaternion().setFromRotationMatrix(mb),t);
    const pa=new Vector3().setFromMatrixPosition(ma).lerp(new Vector3().setFromMatrixPosition(mb),t);
    return new Matrix4().compose(pa,qa,new Vector3(1,1,1)).toArray();
  };
  const small=document.createElement('canvas');
  const finalToggle=el<HTMLInputElement>('photo-final-walls');
  const finalWallList=completedWalls.filter(w=>w.top&&w.bottom&&w.a&&w.b);
  el('photo-final-label').hidden=!finalWallList.length;finalToggle.checked=!!finalWallList.length;
  slider.max=String(photos.length-1);slider.value=String(Math.max(0,photos.findIndex(p=>p.clicks.length>0)));
  const draw=()=>{
    const shot=photos[Number(slider.value)],jpeg=files[shot.file];if(!jpeg)return;
    if(photoURL.value)URL.revokeObjectURL(photoURL.value);
    const url=URL.createObjectURL(new Blob([new Uint8Array(jpeg)],{type:'image/jpeg'}));photoURL.value=url;
    const image=new Image();
    const questView=shot.source==='media-camera'?(shot.cameraView??questCameraView(cameraSettings,headAt(shot),shot.width,shot.height)):null;
    const view=shot.registration==='xr-view'?shot.views.find(v=>v.eye===shot.eye):questView??undefined;
    const clickMarkers=clickEvents.filter(e=>shot.clicks.includes(e.click as number)&&e.epoch===shot.epoch&&Array.isArray(e.marker)).map(e=>e.marker as Point);
    const drawOverlay=(target:HTMLCanvasElement,view:{eye:string;pose:number[];projection:number[]})=>{
      if(!shot.aligned)return;
      const c=target.getContext('2d')!;c.strokeStyle='#00ffe0';c.lineWidth=Math.max(2,target.width/480);
      for(const wall of finalToggle.checked?finalWallList:[...shot.walls,...(shot.preview?[shot.preview]:[])]){
        const a:Point=[wall.a[0],wall.topEnds?.[0]??wall.top.y,wall.a[1]],b:Point=[wall.b[0],wall.topEnds?.[1]??wall.top.y,wall.b[1]];
        const corners:Point[]=[a,b,[b[0],wall.bottom.y,b[2]],[a[0],wall.bottom.y,a[2]]];
        for(let i=0;i<4;i++){
          const segment=projectSegment(corners[i],corners[(i+1)%4],view,target.width,target.height);
          if(segment){c.beginPath();c.moveTo(...segment[0]);c.lineTo(...segment[1]);c.stroke();}
        }
      }
      for(const marker of [shot.marker,shot.first,...clickMarkers])if(marker){
        const p=project(marker,view,target.width,target.height);if(!p)continue;c.beginPath();c.arc(p[0],p[1],Math.max(4,target.width/150),0,2*Math.PI);c.stroke();
      }
    };
    caption.textContent='Image '+(Number(slider.value)+1)+' / '+photos.length+' · '+(shot.at/1000).toFixed(2)+' s'+(shot.clicks.length?' · trigger '+shot.clicks.join(', '):'')+(shot.markerSource?' · '+shot.markerSource+' marker':'')+(shot.markerSource==='rgb'&&shot.markerAt!=null?' · observed '+Math.max(0,(shot.at-shot.markerAt)/1000).toFixed(1)+' s ago':'')+(finalToggle.checked?' · final walls':' · at capture')+' · '+(questView?'Quest calibrated RGB · estimated 70 ms exposure delay · cyan: selected marker/walls':view?'Calibrated RGB · cyan: predicted marker/walls':'RGB only · sensor pose unavailable; no pixel overlay');
    image.onload=()=>{
      if(photoURL.value!==url)return;
      canvas.width=shot.width;canvas.height=shot.height;
      canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
      if(view)drawOverlay(canvas,view);
      const aim=shot.visionAim??shot.aim??(shot.modelAt!==null?queries.get(shot.modelAt)?.aim??shot.marker:shot.marker);
      if(!view||!shot.aligned||!aim)return;
      small.width=Math.min(640,shot.width);small.height=Math.round(small.width*shot.height/shot.width);
      const sc=small.getContext('2d',{willReadFrequently:true})!;
      sc.drawImage(image,0,0,small.width,small.height);
      const hit=rgbJunction(luma(sc.getImageData(0,0,small.width,small.height).data,small.width,small.height),view,aim);
      if(hit){
        const x=hit.pixel[0]*shot.width/small.width,y=hit.pixel[1]*shot.height/small.height,c=canvas.getContext('2d')!;
        c.strokeStyle='#ff9d22';c.lineWidth=3;c.beginPath();c.arc(x,y,10,0,2*Math.PI);c.moveTo(x-15,y);c.lineTo(x+15,y);c.moveTo(x,y-15);c.lineTo(x,y+15);c.stroke();
        const delta=shot.marker?Math.hypot(...hit.point.map((p,i)=>p-shot.marker![i])):null;
        caption.textContent+=' · orange: detected RGB junction'+(delta!==null?' · separation '+Math.round(delta*100)+' cm (estimated)':'');
      }
    };
    image.src=url;
    const f=frames.get(shot.depthAt??NaN)??frames.get(shot.modelAt??NaN);
    depthCanvas.hidden=!f;
    depthCaption.textContent=f?(f.at===shot.depthAt?'Same XR frame':'Last model frame')+' · depth '+(f.at/1000).toFixed(2)+' s · cyan: predicted marker/walls':'No retained depth for this image';
    if(f){
      const decoded=decode(f,flip),w=f.width,h=f.height;
      depthCanvas.width=w;depthCanvas.height=h;
      const dc=depthCanvas.getContext('2d')!,pixels=dc.createImageData(w,h);
      for(let i=0;i<decoded.depth.length;i++){
        const d=decoded.depth[i],value=d?Math.round(255*(1-Math.min(d/6,1))):0;
        const k=i*4;pixels.data[k]=pixels.data[k+1]=pixels.data[k+2]=value;pixels.data[k+3]=255;
      }
      dc.putImageData(pixels,0,0);drawOverlay(depthCanvas,{eye:'depth',pose:f.pose,projection:f.projection});
    }
  };
  slider.oninput=draw;finalToggle.onchange=draw;draw();
}
function save(){
  history.sort((a,b)=>a.at-b.at);
  const data=new Uint8Array(bytes);
  let offset=0;const pictures=history.map(({rgba,far,...rest})=>{const start=offset;data.set(rgba,offset);offset+=rgba.length;return {...rest,start,far:String(far)};});
  const meta={schema:'room-map-3-rgb',made:new Date().toISOString(),report:depthReport,notes:el<HTMLTextAreaElement>('notes').value,walls:finalWalls,map:result,scene:finalScene,events,pictures,models,rgb};
  const url=URL.createObjectURL(new Blob([zipSync({'walls.json':strToU8(JSON.stringify(meta)),'depth.bin':data,...rgbFiles},{level:4}) as Uint8Array<ArrayBuffer>],{type:'application/zip'}));
  const a=document.createElement('a');a.href=url;a.download='wall-test-'+new Date().toISOString().slice(0,16).replace(/[T:]/g,'-')+'.zip';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
  status('Saved recording with '+rgb.length+' RGB images, depth, calibration, selections, model queries and reconstructed walls.');
}

/** Re-run the new model on recorded depth, including old Wall Lab recordings.
 * The saved result is only a comparison, never training/ground truth. */
async function replay(file:File){
  const {unpack}=await import('./replay.js');
  const input=new Uint8Array(await file.arrayBuffer());
  const {meta,data}=unpack(input);
  const native=meta as unknown as CaptureMeta;
  const worker=new Worker(new URL('./reconstruction/worker.ts',import.meta.url),{type:'module'});
  const request=(message:FrameMessage|QueryMessage)=>new Promise<{snapshot:RoomSnapshot;corner:MeasuredCorner|null}>((resolve,reject)=>{
    worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));worker.postMessage(message);
  });
  let i=0,last=new RoomMap().snapshot,traceStatus='';
  try{
    if(native.models){
      const frames=new Map(meta.pictures.map(f=>[f.at,f]));
      let checked=0,changed=0,missing=0,queryOnly=0;
      for(const trace of native.models){
        const f=frames.get(trace.request.at);
        if(trace.response.accepted&&!f){missing++;continue;}
        const frame=f?decode({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)},meta.report.flip??true):null;
        if(!frame)queryOnly++;
        const replayed=await request(frame?{...trace.request,frame}:trace.request);
        last=replayed.snapshot;checked++;
        const delta=cornerDifference(trace.response.corner,replayed.corner);
        if(delta===null||delta>1e-5||last.frames!==trace.response.frames)changed++;
        if(checked%10===0)status('Replaying model queries '+checked+' / '+native.models.length);
      }
      traceStatus=' Chronological replay: '+checked+' queries, '+changed+' changed results, '+missing+' missing accepted frames. '+queryOnly+' query-only (duplicate depth not retained).';
    }else while(i<meta.pictures.length){
      const f=meta.pictures[i++];
      const view=decode({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)},meta.report.flip??true);
      last=(await request({epoch:0,frame:view,at:f.at,scene:i===1?native.map?.scene:undefined,meshCount:native.map?.meshCount})).snapshot;
      if(i%10===0)status('Reconstructing '+i+' / '+meta.pictures.length+' frames');
    }
    let imageBytes=0;
    const photos=unzipSync(input,{filter(f){if(!/^rgb\/\d+\.jpg$/.test(f.name))return false;imageBytes+=f.originalSize;if(imageBytes>RGB_LIMIT)throw Error('RGB recording too large');return true;}});
    const visualShots=(native.rgb??[]).filter(shot=>shot.cameraView&&shot.visionAim&&shot.visionAppliedAt!==undefined);
    if(visualShots.length){
      const visualWorker=new Worker(new URL('./rgb-worker.ts',import.meta.url),{type:'module'});
      const track=new VisualCornerTrack();
      let checked=0,changed=0,missing=0,epoch=-1;
      try{
        for(const shot of visualShots){
          const jpeg=photos[shot.file];
          if(!jpeg){missing++;continue;}
          if(shot.epoch!==epoch){epoch=shot.epoch;track.reset();}
          const result=await new Promise<VisualResponse>((resolve,reject)=>{
            visualWorker.onmessage=e=>resolve(e.data);visualWorker.onerror=e=>reject(Error(e.message));
            visualWorker.postMessage({at:shot.at,epoch,jpeg,view:shot.cameraView!,aim:shot.visionAim!} satisfies VisualRequest);
          });
          const observation=result.observation,expected=shot.vision??null;
          const delta=observation&&expected?Math.hypot(...observation.point.map((p,i)=>p-expected.point[i])):observation===expected?0:Infinity;
          const measured=observation?track.add(shot.at,observation.point):null;
          const cornerDelta=cornerDifference(shot.visionCorner??null,measured);
          if(delta>1e-5||cornerDelta===null||cornerDelta>1e-5||Boolean(result.error)!==Boolean(shot.visionIssue&&shot.visionIssue!=='No observed depth face pair near the RGB junction'))changed++;
          checked++;
          if(checked%10===0)status('Replaying RGB junctions '+checked+' / '+visualShots.length);
        }
      }finally{visualWorker.terminate();}
      traceStatus+=' RGB replay: '+checked+' shutters, '+changed+' changed results, '+missing+' missing images.';
    }
    // Re-measure saved endpoints as search regions only. The original lines
    // remain a separate dashed comparison; unsupported walls stay unsolved.
    const originals=meta.walls??[], walls:Wall[]=[];
    const ceiling=last.horizontal.filter(h=>h.ceiling).sort((a,b)=>b.points.length-a.points.length)[0];
    const confirmedPlacement=(native.report as {placement?:string}).placement==='user-confirmed-ceiling-corners'||visualShots.length>0;
    if(!confirmedPlacement&&ceiling&&meta.pictures.length){
      const corners=new Map<string,MeasuredCorner|null>(),pose=meta.pictures.at(-1)!.pose,eye:Point=[pose[12],pose[13],pose[14]];
      const at=meta.pictures.at(-1)!.at,corner=async(p:[number,number])=>{
        const key=p.join(',');
        if(!corners.has(key))corners.set(key,(await request({epoch:native.models?.at(-1)?.request.epoch??0,at,aim:[p[0],ceiling.y,p[1]]})).corner);
        return corners.get(key)??null;
      };
      for(const original of originals){
        const a=await corner(original.a),b=await corner(original.b);
        if(!a||!b||!sameWall(a,b))continue;
        const w=wallFromCorners(a.point,b.point,{y:0,measured:false},eye,walls.length+1);
        if(w)walls.push(w);
      }
    }
    showResults(last,confirmedPlacement?(native.walls??[]):walls,confirmedPlacement?[]:originals);
    el<HTMLButtonElement>('download').disabled=true;
    status((confirmedPlacement?(visualShots.length?'Replayed calibrated RGB and depth. ':'Replayed depth. ')+'Saved wall lines are the user-confirmed placements, not independently measured ground truth.':originals.length?'Replayed with the new model. '+walls.length+' of '+originals.length+' saved walls verified from the retained depth. Dashed lines are the original estimates, not ground truth.':'Replayed with the new model. Grey points are observed depth.')+traceStatus);
    reviewPhotos(native.rgb??[],photos,meta.pictures.map(f=>({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)})),meta.report.flip??true,meta.events as unknown as Record<string,unknown>[],(meta.report as {rgb?:{settings?:Record<string,unknown>}}).rgb?.settings,native.models??[],native.walls??[]);

  }finally{worker.terminate();}
}
el('start').addEventListener('click',()=>void start().catch(e=>{status('Could not start: '+String(e));el<HTMLButtonElement>('start').disabled=false;}));
el('download').addEventListener('click',save);
el<HTMLInputElement>('recording').addEventListener('change',e=>{const f=(e.target as HTMLInputElement).files?.[0];if(f)void replay(f).catch(e=>status('Replay failed: '+String(e)));});
