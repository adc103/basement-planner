/** Wall Lab: live ceiling measurements, two deliberately selected corners. */
import {
  BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh,
  MeshBasicMaterial, PerspectiveCamera, Points, PointsMaterial, Quaternion, RingGeometry, Scene, SphereGeometry, DoubleSide,
  Vector3, WebGLRenderer,
} from '@iwsdk/core';
import { strToU8, zipSync } from 'fflate';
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
import { CornerPlacement, sameWall, selectCorner, wallFromCorners } from './reconstruction/corner-wall.js';
import { SceneReader, type SceneData } from './reconstruction/scene-data.js';
import { RoomPanel, WallOutline, length, type Action } from './reconstruction/visuals.js';
import type { FrameMessage, QueryMessage } from './reconstruction/worker.js';
import type { MeasuredCorner } from './reconstruction/local-corner.js';

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const status=(s:string)=>{el('status').textContent=s;};
const feet=(m:number)=>formatLength(m/.0254,2);
const SIZE=320, CAPTURE_MS=160;
const modes=['Walls','Depth','Compare','Scene'] as const;
type Taken=RawDepth&{at:number;head:number[];tracking:WallOrigin['tracking'];roomFromBase:number[]};
type CaptureMeta={pictures:(Omit<Taken,'rgba'|'far'>&{start:number;far:string})[];report:{flip:boolean};walls?:Wall[];map?:RoomSnapshot};
let history:Taken[]=[], events:Record<string,unknown>[]=[], bytes=0;
let finalWalls:Wall[]=[], result:RoomSnapshot=new RoomMap().snapshot;
let finalScene:SceneData={planes:[],mesh:[],meshCount:0};
let ended=false, trouble='';
const retain=(f:Taken)=>{
  if(history.some(q=>q.at===f.at))return;
  if(bytes+f.rgba.length>94*1024*1024){depthReport.truncated=true;return;}
  bytes+=f.rgba.length;history.push(f);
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
  const optionalFeatures=['anchors','depth-sensing','hand-tracking','layers','plane-detection','mesh-detection'];
  if(requested==='unbounded')optionalFeatures.push('unbounded');
  let session:XRSession;
  try{
    session=await xr.requestSession('immersive-ar',{
      requiredFeatures:['local-floor'],optionalFeatures,
      depthSensing:{usagePreference:['gpu-optimized','cpu-optimized'],dataFormatPreference:['float32','unsigned-short','luminance-alpha']},
    } as unknown as XRSessionInit);
  }catch(e){renderer.dispose();throw e;}
  const features=(session as unknown as {enabledFeatures?:string[]}).enabledFeatures??[];
  Object.assign(depthReport,{engine:'room-map',placement:'measured-three-plane-corners',schema:2,features,requested,active:features.includes('unbounded')?'unbounded':'local-floor',ua:navigator.userAgent,size:SIZE});
  renderer.xr.setReferenceSpaceType(depthReport.active as XRReferenceSpaceType);
  history=[];events=[];bytes=0;delete depthReport.truncated;finalWalls=[];result=new RoomMap().snapshot;finalScene={planes:[],mesh:[],meshCount:0};ended=false;trouble='';
  const level:FloorSpaceState={ready:false,resets:0,session:null,localFloor:null};
  const leveller=new FloorLeveller({
    getReferenceSpace:()=>renderer.xr.getReferenceSpace() as unknown as LevelSpace|null,
    setReferenceSpace:space=>renderer.xr.setReferenceSpace(space as unknown as XRReferenceSpace),
    offset:(base,t)=>{const k=t as unknown as XRRigidTransform;return (base as unknown as XRReferenceSpace).getOffsetReferenceSpace(new XRRigidTransform(k.position,k.orientation)) as unknown as LevelSpace;},
    status:s=>{depthReport.space=s;},log:s=>console.info(s),
  },level);
  feedback.attach(session);feedback.unlock();session.addEventListener('selectstart',feedback.unlock);
  const began=performance.now(),since=()=>Math.round(performance.now()-began);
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
  let modelBusy=false,modelFrame:Taken|null=null,lastModelCapture:Taken|null=null,newest:DepthView|null=null,lastCapture:Taken|null=null,latestAt=-Infinity;
  const placement=new CornerPlacement();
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
  /** Ray/ceiling hit is only the search region; the independently measured
   * three-plane intersection is the sole selectable endpoint. */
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
    }else if(rayT!==null)activeCorner=measuredCorner;
    if(activeCorner&&selectCorner(activeCorner.point,a,b,ghost)){
      cornerReady=placement.canSelect(activeCorner);cornerMismatch=!cornerReady;
    }
  }
  const trigger=(i:number)=>{
    pickedHand=handSides[i];hand=controllers[i];point();
    if(panelHit){action(over);return;}
    if(!aligned){notice('Wait for room tracking');return;}
    if(rayT===null){notice(placement.first?'Aim up at the second corner':'Look up to measure the ceiling');return;}
    if(!cornerReady||!activeCorner){notice(cornerMismatch?'Choose the other end of this wall':'Move slightly · show both walls and ceiling');return;}
    if(lastModelCapture)retain(lastModelCapture);
    head.toArray(eyePoint);
    const second=!!placement.first;
    const wall=placement.confirm(activeCorner,result,eyePoint);
    if(second&&!wall){notice('Choose a different corner');return;}
    events.push({at:since(),frameAt:modelAt,corner:second?2:1,point:[...ghost],aim:[...hit],measurement:activeCorner,reused:reusing,rayOrigin:[...a],rayDirection:[...b]});
    if(wall)add(wall);
    else {hintUntil=0;feedback.emit('tap',pickedHand);}
  };
  controllers.forEach((c,i)=>c.addEventListener('select' as never,()=>trigger(i)));
  worker.onmessage=(e:MessageEvent<{epoch:number;at:number;snapshot:RoomSnapshot;corner:MeasuredCorner|null;ms:number}>)=>{
    const f=modelFrame;modelBusy=false;modelFrame=null;
    if(ended||e.data.epoch!==epoch)return;
    modelMs=e.data.ms;modelAt=e.data.at;lastModelCapture=f;const old=result.frames;result=e.data.snapshot;measuredCorner=e.data.corner;
    if(f&&result.frames!==old)retain(f);
    if(mode===3)syncDiagnostics();
  };
  worker.onerror=e=>{trouble='Reconstruction: '+e.message;modelBusy=false;modelFrame=null;};
  const reader=new SceneReader();
  let lastTime=performance.now(), labelAt=-Infinity, captureCount=0;
  function update(now:number,frame:XRFrame){
    const dt=Math.max(.001,Math.min(.1,(now-lastTime)/1000));lastTime=now;
    leveller.update(session as unknown as LevelSession,frame as unknown as LevelFrame);
    if(level.resets!==epoch){
      epoch=level.resets;restoring=true;aligned=false;newest=null;latestAt=-Infinity;proposal=null;measuredCorner=null;cornerReady=false;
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
    aligned=located&&!!viewer&&origin?.tracking!=='lost'&&!viewer?.emulatedPosition;
    walls.visible=aligned;diagnostics.visible=aligned&&mode===3;
    if(!viewer||!view){dot.visible=false;beam.mesh.visible=false;suggested.visible=false;confirmed.visible=false;return;}
    if(origin)rig.matrix.copy(origin.roomFromBase);
    eye.matrix.fromArray(viewer.transform.matrix).decompose(eye.position,eye.quaternion,eye.scale);rig.updateMatrixWorld(true);
    eye.getWorldPosition(head);eye.getWorldQuaternion(headQ);
    panel.place(head,headQ);
    const steady=pastQ.angleTo(headQ)/dt<1.45&&pastPos.distanceTo(head)/dt<1.2;
    pastQ.copy(headQ);pastPos.copy(head);
    if(aligned&&now-sceneAt>1400){
      sceneAt=now;
      try{finalScene=reader.read(frame,base,origin!.roomFromBase);sceneDirty=true;if(mode===3)syncDiagnostics();}catch(e){depthReport.sceneIssue=String(e);}
    }
    if(aligned&&steady&&!reading&&now-last>CAPTURE_MS){
      last=now;
      let job:Promise<RawDepth>|null=null;
      // A denied/unavailable depth feature must not stop drawing feedback.
      try{
        if(!features.length||features.includes('depth-sensing'))
          job=takeDepth(gl,session,frame,view,(renderer.xr as unknown as {getBinding():DepthBinding|null}).getBinding(),SIZE);
      }catch(e){trouble='Depth: '+String(e);}
      if(job){
        const token=epoch,at=since(),pose=eye.matrixWorld.toArray(),tracking=origin!.tracking;
        capture.copy(rig.matrix);reading=true;
        job.then(f=>{
          if(ended||token!==epoch)return;
          sensor.fromArray(f.pose).premultiply(capture).toArray(f.pose);
          lastCapture={...f,at,head:pose,tracking,roomFromBase:capture.toArray()};captureCount++;
          // CPU readback is packed top-first; actual Quest GPU captures
          // are bottom-first. Check initial frames against the physical floor.
          if(flip===null){
            up+=floorFit(decode(f,false));down+=floorFit(decode(f,true));flipVotes++;
            if(flipVotes>=3){flip=Math.abs(up-down)>.12?down>up:session.depthUsage==='gpu-optimized';depthReport.flip=flip;depthReport.upVotes=up;depthReport.downVotes=down;}
          }
          if(flip===null)return;
          newest=decode(f,flip);latestAt=at;
          if(mode===1||mode===2)dots.refresh(inspect,newest,proposal??finalWalls.at(-1)??null);
          // Drop redundant reconstruction jobs while the worker is busy.
          // The last measured ceiling remains in the anchored room frame.
          if(!modelBusy){
            modelBusy=true;modelFrame=lastCapture;
            const message:FrameMessage={epoch,frame:newest,at};
            if(aligned&&!panelHit&&!reusing&&rayT!==null)message.aim=[...hit];
            if(sceneDirty){message.scene=finalScene.planes;message.meshCount=finalScene.meshCount;sceneDirty=false;}
            worker.postMessage(message);
          }
        }).catch(e=>{trouble=String(e);}).finally(()=>{reading=false;});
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
        suggested.position.copy(dot.position);suggested.quaternion.copy(headQ);suggested.visible=true;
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
    if(!aligned)hud.hide(0);else hud.updateScale(eye,dt);
    dots.show(inspect,aligned,fresh);
    if(now-labelAt>180){
      labelAt=now;
      const measured=result.horizontal.some(h=>h.ceiling&&h.points.length>=20);
      const label=now<hintUntil?hint:!level.ready?'Establishing floor tracking':!aligned?'Restoring room tracking':trouble&&!measured?'Measurement error · download a recording':placement.first
        ?cornerReady?'Select second corner':cornerMismatch?'Choose the other end of this wall':'Measure second corner'
        :!measured?(features.length&&!features.includes('depth-sensing')?'Allow spatial data and restart':'Look up · measuring ceiling depth'):cornerReady?'Select first ceiling corner':'Aim at an upper corner';
      const detail=proposal?feet(length(proposal))+' · pull trigger to confirm':cornerReady?(reusing?'Existing corner · pull trigger':'Measured corner · pull trigger'):measured?'Move slightly · show both walls and ceiling':'Look toward an exposed ceiling';
      panel.draw('Wall Lab   ·   '+committed.length+' added',mode===2?'Compare · move and check the frozen points':label,mode===3?'Gold · live ceiling   /   Blue · saved scene':detail,modes[mode],!!placement.first,committed.length>0,over);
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
  session.addEventListener('end',()=>{
    ended=true;renderer.setAnimationLoop(null);worker.terminate();origin?.dispose();leveller.update(null,null);
    session.removeEventListener('selectstart',feedback.unlock);feedback.dispose();
    for(const c of controllers)c.removeFromParent();
    outline.dispose();for(const w of committed)w.visual.dispose();
    panel.dispose();hud.dispose();dots.dispose();beam.mesh.material.dispose();dot.geometry.dispose();dot.material.dispose();
    for(const m of [suggested,confirmed]){m.geometry.dispose();m.material.dispose();}
    cloudGeo.dispose();cloud.material.dispose();lineGeo.dispose();lines.material.dispose();renderer.dispose();
    Object.assign(depthReport,{captureCount,viewCount,modelMs,trouble});
    showResults(result,finalWalls);el<HTMLButtonElement>('download').disabled=!history.length;startButton.disabled=false;status(trouble||'Session finished. Download a capture to investigate alignment.');
  },{once:true});
  await renderer.xr.setSession(session);status('');
}

function save(){
  if(!history.length){status('No depth frames captured yet.');return;}
  history.sort((a,b)=>a.at-b.at);
  const data=new Uint8Array(bytes);
  let offset=0;const pictures=history.map(({rgba,far,...rest})=>{const start=offset;data.set(rgba,offset);offset+=rgba.length;return {...rest,start,far:String(far)};});
  const meta={schema:'room-map-2',made:new Date().toISOString(),report:depthReport,notes:el<HTMLTextAreaElement>('notes').value,walls:finalWalls,map:result,scene:finalScene,events,pictures};
  const url=URL.createObjectURL(new Blob([zipSync({'walls.json':strToU8(JSON.stringify(meta)),'depth.bin':data},{level:4}) as Uint8Array<ArrayBuffer>],{type:'application/zip'}));
  const a=document.createElement('a');a.href=url;a.download='wall-test-'+new Date().toISOString().slice(0,16).replace(/[T:]/g,'-')+'.zip';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
  status('Saved recording with depth, poses, scene geometry, selections and reconstructed walls.');
}

/** Re-run the new model on recorded depth, including old Wall Lab recordings.
 * The saved result is only a comparison, never training/ground truth. */
async function replay(file:File){
  const {unpack}=await import('./replay.js');
  const {meta,data}=unpack(new Uint8Array(await file.arrayBuffer()));
  const native=meta as unknown as CaptureMeta;
  const worker=new Worker(new URL('./reconstruction/worker.ts',import.meta.url),{type:'module'});
  const request=(message:FrameMessage|QueryMessage)=>new Promise<{snapshot:RoomSnapshot;corner:MeasuredCorner|null}>((resolve,reject)=>{
    worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));worker.postMessage(message);
  });
  let i=0,last=new RoomMap().snapshot;
  try{
    while(i<meta.pictures.length){
      const f=meta.pictures[i++];
      const view=decode({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)},meta.report.flip??true);
      last=(await request({epoch:0,frame:view,at:f.at,scene:i===1?native.map?.scene:undefined,meshCount:native.map?.meshCount})).snapshot;
      if(i%10===0)status('Reconstructing '+i+' / '+meta.pictures.length+' frames');
    }
    // Re-measure saved endpoints as search regions only. The original lines
    // remain a separate dashed comparison; unsupported walls stay unsolved.
    const originals=meta.walls??[], walls:Wall[]=[];
    const ceiling=last.horizontal.filter(h=>h.ceiling).sort((a,b)=>b.points.length-a.points.length)[0];
    if(ceiling){
      const corners=new Map<string,MeasuredCorner|null>(),pose=meta.pictures.at(-1)!.pose,eye:Point=[pose[12],pose[13],pose[14]];
      const at=meta.pictures.at(-1)!.at,corner=async(p:[number,number])=>{
        const key=p.join(',');
        if(!corners.has(key))corners.set(key,(await request({epoch:0,at,aim:[p[0],ceiling.y,p[1]]})).corner);
        return corners.get(key)??null;
      };
      for(const original of originals){
        const a=await corner(original.a),b=await corner(original.b);
        if(!a||!b||!sameWall(a,b))continue;
        const w=wallFromCorners(a.point,b.point,{y:0,measured:false},eye,walls.length+1);
        if(w)walls.push(w);
      }
    }
    showResults(last,walls,originals);
    el<HTMLButtonElement>('download').disabled=true;
    status(originals.length?'Replayed with the new model. '+walls.length+' of '+originals.length+' saved walls verified from the retained depth. Dashed lines are the original estimates, not ground truth.':'Replayed with the new model. Grey points are observed depth.');

  }finally{worker.terminate();}
}
el('start').addEventListener('click',()=>void start().catch(e=>{status('Could not start: '+String(e));el<HTMLButtonElement>('start').disabled=false;}));
el('download').addEventListener('click',save);
el<HTMLInputElement>('recording').addEventListener('change',e=>{const f=(e.target as HTMLInputElement).files?.[0];if(f)void replay(f).catch(e=>status('Replay failed: '+String(e)));});
