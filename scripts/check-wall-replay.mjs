// Exercise the lab with synthetic depth and a real browser video stream.
// The known 4 m room must be measured before any walls are added.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

function roomRecording() {
  const size=160, fov=.82, yaw=[0,.55,-.55,.85,-.85,0];
  const depth=new Uint8Array(yaw.length*size*size*4);
  const pictures=yaw.map((angle,i)=>{
    const x=i%2?.12:-.12, eye=1.55, c=Math.cos(angle),s=Math.sin(angle);
    const p=Math.sin(.17),q=Math.cos(.17);
    const pose=[c,0,s,0,-s*p,q,c*p,0,-s*q,-p,c*q,0,x,eye,0,1];
    const projection=[fov,0,0,0,0,fov,0,0,0,0,-1,-1,0,0,-.2,0];
    const start=i*size*size*4;
    for(let r=0;r<size;r++)for(let col=0;col<size;col++){
      const u=((col+.5)*2/size-1)/fov,v=(1-(r+.5)*2/size)/fov;
      const dx=c*u-s*p*v+s*q,dy=q*v+p,dz=s*u+c*p*v-c*q;
      const t=Math.min(dx>0?(2-x)/dx:(-2-x)/dx,dy>0?(2.4-eye)/dy:-eye/dy,2/Math.abs(dz));
      const mm=Math.round(t*1000), k=start+(r*size+col)*4;
      depth[k]=mm&255;depth[k+1]=mm>>8;
    }
    return {at:i*200,head:pose,pose,projection,width:size,height:size,start,buffer:false,near:.1,far:'Infinity'};
  });
  const json=JSON.stringify({pictures,events:[],walls:[],ceiling:2.4,report:{flip:false}});
  return Buffer.from(zipSync({'walls.json':strToU8(json),'depth.bin':depth}));
}

// This page owns a standalone WebXR renderer, not the main app's SDK world.
// Boot a real emulated immersive session and observe both the panel's canvas
// text and WebGL draw calls. A flat ZIP replay alone cannot catch blank XR.
async function checkImmersiveRendering(lab) {
  const require=createRequire(import.meta.url);
  await lab.addScriptTag({path:resolve(dirname(require.resolve('iwer')),'../build/iwer.js')});
  await lab.evaluate(()=>{
    // A controllable RGB camera stream exercises the real browser shutter and
    // ZIP encoder without assuming access to camera hardware in CI.
    const rgb=document.createElement('canvas');rgb.width=320;rgb.height=240;
    const ctx=rgb.getContext('2d');ctx.fillStyle='#c8a985';ctx.fillRect(0,0,320,240);
    ctx.fillStyle='#624b37';ctx.fillRect(160,0,160,240);ctx.fillStyle='#f2ddbc';ctx.fillRect(0,0,320,45);
    const cameraStream=rgb.captureStream(12);
    const timer=setInterval(()=>{if(cameraStream.getVideoTracks()[0].readyState==='ended'){clearInterval(timer);return;}ctx.fillStyle='#d7bf9d';ctx.fillRect(10,10,5,5);},100);
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>cameraStream});
    const config=IWER.metaQuest3;
    const device=new IWER.XRDevice({...config,supportedFeatures:[...new Set([...config.supportedFeatures,'depth-sensing'])]});
    device.installRuntime({forceInstall:true});
    device.position.set(0,1.6,0);
    device.quaternion.set(0,0,0,1);
    device.primaryInputMode='controller';
    const probe=window.wallLabProbe={device,draws:0,status:'',title:'',depth:false,depthFrames:0};
    // Feed actual CPU depth through the same XRFrame path used on a headset,
    // including the projection and view pose (not a precomputed wall).
    Object.defineProperty(IWER.XRSession.prototype,'depthUsage',{configurable:true,get:()=> 'cpu-optimized'});
    Object.defineProperty(IWER.XRSession.prototype,'depthDataFormat',{configurable:true,get:()=> 'float32'});
    IWER.XRFrame.prototype.getDepthInformation=function(view){
      if(!probe.depth)return null;
      probe.depthFrames++;
      const size=160, data=new Float32Array(size*size), m=view.transform.matrix, q=view.projectionMatrix;
      for(let r=0;r<size;r++)for(let c=0;c<size;c++){
        const u=((c+.5)*2/size-1+q[8])/q[0],v=(1-(r+.5)*2/size+q[9])/q[5];
        const dx=m[0]*u+m[4]*v-m[8],dy=m[1]*u+m[5]*v-m[9],dz=m[2]*u+m[6]*v-m[10];
        data[r*size+c]=Math.min(((dx>0?2:-2)-m[12])/dx,((dy>0?2.4:0)-m[13])/dy,((dz>0?2:-2)-m[14])/dz);
      }
      return {width:size,height:size,data:data.buffer,rawValueToMeters:1,normDepthBufferFromNormView:new XRRigidTransform()};
    };
    probe.aim=(x,y,z)=>{
      const controller=device.controllers.right;
      controller.position.set(0,1.4,0);
      const l=Math.hypot(x,y-1.4,z),dx=x/l,dy=(y-1.4)/l,dz=z/l;
      const n=Math.hypot(dy,dx,1-dz);
      controller.quaternion.set(dy/n,-dx/n,0,(1-dz)/n);
    };
    const draw=WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements=function(...args){
      probe.draws++;
      return draw.apply(this,args);
    };
    const text=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(value,...args){
      if(this.canvas.width===1200&&this.canvas.height===600){
        if(args[1]===163)probe.status=String(value);
        if(args[1]===62)probe.title=String(value);
      }
      return text.call(this,value,...args);
    };
  });
  await lab.locator('#start').click();
  await lab.waitForFunction(()=>{
    const p=window.wallLabProbe;
    return p.device.activeSession&&p.draws>0&&/depth|tracking|spatial data/i.test(p.status);
  },{},{timeout:12000});
  // Turn the user substantially while they have no depth. The HUD must keep
  // rendering instead of disappearing with a wrist or the map's readiness.
  const before=await lab.evaluate(()=>{
    const p=window.wallLabProbe;
    p.device.quaternion.set(0,Math.sin(.65),0,Math.cos(.65));
    return p.draws;
  });
  await lab.waitForFunction(n=>window.wallLabProbe.draws>n+2,before,{timeout:5000});
  // Scan each corner from two distinct views. Intentionally aim 10 cm away
  // from the true intersection: the marker, not the controller ray, must
  // determine the actual stored geometry.
  async function scanCorner(x,z=-2,second=x>0){
    const first=await lab.evaluate(({x,z})=>{
      const p=window.wallLabProbe, yaw=Math.atan2(-x,-z),pitch=.28;
      p.device.quaternion.set(Math.cos(yaw/2)*Math.sin(pitch/2),Math.sin(yaw/2)*Math.cos(pitch/2),-Math.sin(yaw/2)*Math.sin(pitch/2),Math.cos(yaw/2)*Math.cos(pitch/2));
      p.device.position.set(x<0?-.10:.10,1.6,.12);
      p.aim(x+(x<0?.10:-.10),2.4,z+(z<0?.05:-.05));p.depth=true;
      return p.depthFrames;
    },{x,z});
    await lab.waitForFunction(n=>window.wallLabProbe.depthFrames>n+3,first,{timeout:8000});
    await lab.evaluate(x=>window.wallLabProbe.device.position.set(x<0?-.27:.27,1.6,.12),x);
    const expected=second?/Select second corner/:/Select first ceiling corner/;
    await lab.waitForFunction(source=>new RegExp(source).test(window.wallLabProbe.status),expected.source,{timeout:12000});
  }
  async function clickCorner(){
    await lab.evaluate(()=>window.wallLabProbe.device.controllers.right.updateButtonValue('trigger',1));
    await lab.waitForTimeout(180);
    await lab.evaluate(()=>window.wallLabProbe.device.controllers.right.updateButtonValue('trigger',0));
  }
  // A failed trigger must be recorded too, even before depth appears.
  await lab.evaluate(()=>window.wallLabProbe.aim(-2,2.4,-2));
  await clickCorner();
  await lab.waitForTimeout(450);
  await scanCorner(-2);
  assert.match(await lab.evaluate(()=>window.wallLabProbe.title),/0 added/);
  await clickCorner();
  await lab.waitForFunction(()=>/Measure second corner|Select second corner|Choose the other end/.test(window.wallLabProbe.status),{},{timeout:5000});
  assert.match(await lab.evaluate(()=>window.wallLabProbe.title),/0 added/);
  await scanCorner(2);
  await clickCorner();
  await lab.waitForFunction(()=>/1 added/.test(window.wallLabProbe.title),{},{timeout:5000});
  // An explicitly confirmed corner is selectable without a second scan.
  // Add the adjacent wall and require the shared coordinates to be identical.
  await lab.evaluate(()=>{
    const p=window.wallLabProbe;p.depth=false;p.aim(2,2.4,-2);
  });
  await lab.waitForFunction(()=>/Select first ceiling corner/.test(window.wallLabProbe.status),{},{timeout:5000});
  await clickCorner();
  await lab.waitForFunction(()=>/Measure second corner|Choose the other end/.test(window.wallLabProbe.status),{},{timeout:5000});
  await scanCorner(2,2,true);
  await clickCorner();
  await lab.waitForFunction(()=>/2 added/.test(window.wallLabProbe.title),{},{timeout:5000});
  // Deliberately place two points on an observed ceiling edge with no local
  // three-plane intersection. The amber aim dot must be selectable without
  // another depth fit or waiting for an RGB corner.
  await lab.evaluate(()=>{
    const p=window.wallLabProbe;p.depth=false;
    p.device.quaternion.set(Math.sin(.14),0,0,Math.cos(.14));
    p.device.position.set(0,1.6,0);p.aim(-.45,2.4,-2);
  });
  await lab.waitForFunction(()=>/Set first corner/.test(window.wallLabProbe.status),{},{timeout:5000});
  await clickCorner();
  await lab.evaluate(()=>window.wallLabProbe.aim(.45,2.4,-2));
  await lab.waitForFunction(()=>/Set second corner/.test(window.wallLabProbe.status),{},{timeout:5000});
  await clickCorner();
  await lab.waitForFunction(()=>/3 added/.test(window.wallLabProbe.title),{},{timeout:5000});
  // Let the asynchronous camera encoder drain after the last selection.
  // A diagnostic session can also end without a camera, so this is a
  // bounded wait, not a change to the in-headset placement behavior.
  const photosAtEnd=await lab.evaluate(()=>Number(window.wallLabProbe.title.match(/RGB (\d+)/)?.[1]??0));
  await lab.waitForFunction(n=>Number(window.wallLabProbe.title.match(/RGB (\d+)/)?.[1]??0)>n,photosAtEnd,{timeout:5000});
  await lab.waitForTimeout(350);
  await lab.evaluate(()=>window.wallLabProbe.device.activeSession.end());
  await lab.waitForFunction(()=>!document.querySelector('#start').disabled,{},{timeout:5000});
  assert.match(await lab.locator('#summary').innerText(),/3 added walls/);
  const pending=lab.waitForEvent('download',{timeout:5000});
  await lab.locator('#download').click();
  const stream=await (await pending).createReadStream(),chunks=[];
  for await(const bytes of stream)chunks.push(bytes);
  const archive=Buffer.concat(chunks),files=unzipSync(archive),saved=JSON.parse(strFromU8(files['walls.json']));
  assert.equal(saved.schema,'room-map-3-rgb');
  assert.ok(saved.rgb.length>0,JSON.stringify(saved.report.rgb));
  assert.ok(saved.rgb.some(p=>p.registration==='unknown'&&p.source==='media-camera'));
  assert.ok(saved.rgb.every(p=>p.views.length&&p.views[0].projection.length===16&&p.views[0].pose.length===16));
  assert.ok(saved.rgb.some(p=>p.depthAt!==null&&saved.pictures.some(f=>f.at===p.depthAt)));
  assert.ok(saved.rgb.every(p=>files[p.file]?.[0]===255&&files[p.file]?.[1]===216),'JPEG images must be present');
  assert.ok(saved.pictures.every(f=>f.calibration?.bufferFromView.length===16));
  assert.ok(saved.models.some(q=>q.response.accepted&&q.response.fit?.outcome==='measured'));
  assert.ok(saved.models.some(q=>!q.response.accepted));
  assert.ok(saved.events.some(e=>e.outcome==='no-ceiling-hit'||e.outcome==='no-measured-corner'||e.outcome==='tracking'));
  assert.ok(saved.events.filter(e=>e.outcome==='first-corner'||e.outcome==='wall-added').every(e=>saved.rgb.some(p=>p.clicks.includes(e.click))),'Each selected corner needs an image');
  assert.equal(saved.walls.length,3);
  const wall=saved.walls[0], corners=[wall.a,wall.b].sort((a,b)=>a[0]-b[0]);
  assert.ok(Math.abs(corners[0][0]+2)<.035 && Math.abs(corners[1][0]-2)<.035,JSON.stringify(wall));
  assert.ok(corners.every(p=>Math.abs(p[1]+2)<.035),JSON.stringify(wall));
  assert.ok(Math.abs(wall.top.y-2.4)<.015,JSON.stringify(wall));
  assert.deepEqual(wall.ends.map(e=>e.kind),['confirmed','confirmed']);
  const selections=saved.events.filter(e=>e.corner);
  assert.equal(selections.length,6);
  assert.equal(selections[2].reused,true);
  assert.deepEqual(selections[2].point,selections[1].point);
  assert.ok([saved.walls[1].a,saved.walls[1].b].some(p=>p[0]===selections[1].point[0]&&p[1]===selections[1].point[2]));
  assert.ok(selections.slice(0,4).every(e=>e.measurement.views>=2&&e.measurement.spread<=.035));
  assert.ok(selections.slice(4).every(e=>e.measurement.source==='aim'&&e.measurement.views===0));
  assert.ok(selections.slice(4).every(e=>Math.hypot(...e.point.map((v,i)=>v-e.aim[i]))<1e-7));
  assert.ok(saved.rgb.some(p=>p.markerSource==='aim'));
  assert.ok(selections.slice(0,2).every(e=>Math.hypot(e.point[0]-e.aim[0],e.point[2]-e.aim[2])>.07));
  await lab.locator('#recording').setInputFiles({name:'diagnostic.zip',mimeType:'application/zip',buffer:archive});
  await lab.waitForFunction(()=>document.querySelector('#status').textContent.includes('Chronological replay:'),{},{timeout:30000});
  assert.match(await lab.locator('#status').innerText(),/0 changed results, 0 missing accepted frames/);
  await lab.locator('#photo-review').waitFor({state:'visible'});
  assert.match(await lab.locator('#photo-caption').innerText(),/no pixel overlay/);
  const finalOverlay=lab.locator('#photo-final-walls');
  assert.equal(await finalOverlay.isChecked(),true);
  assert.match(await lab.locator('#photo-caption').innerText(),/final walls/);
  await finalOverlay.uncheck();
  assert.match(await lab.locator('#photo-caption').innerText(),/at capture/);
  await finalOverlay.check();
  // Replay independent calibrated JPEGs through the production RGB worker.
  // A blank frame has no junction; a deliberately unrecorded real junction
  // must be flagged as a changed result rather than silently passing.
  const images=await lab.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;
    const c=canvas.getContext('2d');
    c.fillStyle='#808080';c.fillRect(0,0,640,480);
    const blank=canvas.toDataURL('image/jpeg',.95).split(',')[1];
    c.fillStyle='#555';c.fillRect(320,0,320,480);
    c.fillStyle='#7d7d7d';c.fillRect(0,0,320,480);
    c.fillStyle='#a5a5a5';c.beginPath();c.moveTo(-1,-26);c.lineTo(641,-26);c.lineTo(320,102);c.closePath();c.fill();
    return [blank,canvas.toDataURL('image/jpeg',.95).split(',')[1]];
  });
  const fixture=saved.rgb.slice(0,2);
  assert.equal(fixture.length,2);
  for(let i=0;i<fixture.length;i++){
    const shot=fixture[i];
    shot.cameraView={eye:'rgb',pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,0,1],projection:[1.35,0,0,0,0,1.8,0,0,0,0,-1,-1,0,0,-.2,0]};
    shot.width=640;shot.height=480;shot.visionAim=[0,2.4,-2.5];shot.vision=null;shot.visionCorner=null;shot.visionAppliedAt=shot.at;
    files[shot.file]=Buffer.from(images[i],'base64');
  }
  saved.rgb=fixture;files['walls.json']=strToU8(JSON.stringify(saved));
  await lab.locator('#recording').setInputFiles({name:'calibrated.zip',mimeType:'application/zip',buffer:Buffer.from(zipSync(files))});
  await lab.waitForFunction(()=>document.querySelector('#status').textContent.includes('RGB replay:'),{},{timeout:30000});
  assert.match(await lab.locator('#status').innerText(),/RGB replay: 2 shutters, 1 changed results, 0 missing images/);
}

export default async function checkWallReplay({page,frame}) {
  const runtime=frame??page;
  const lab=await page.context().newPage();
  try {
    await lab.goto(new URL('./walls.html',runtime.url()).href,{waitUntil:'domcontentloaded'});
    await lab.locator('#space').selectOption('local-floor');
    assert.equal(await lab.locator('#space').inputValue(),'local-floor');
    await lab.locator('#recording').setInputFiles({name:'room.zip',mimeType:'application/zip',buffer:roomRecording()});
    await lab.locator('#result').waitFor({state:'visible',timeout:20000});
    assert.match(await lab.locator('#status').innerText(),/Replayed with the new model/);
    const summary=await lab.locator('#summary').innerText();
    assert.match(summary,/6 distinct observations/);
    assert.ok(Number(summary.match(/(\d+) observed depth cells/)?.[1])>=30,summary);
    assert.match(summary,/0 added walls/);
    assert.ok(await lab.locator('#map').evaluate(canvas=>{
      const rgba=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let seen=0;
      for(let i=0;i<rgba.length;i+=4)if(rgba[i]===156&&rgba[i+1]===170&&rgba[i+2]===165)seen++;
      return seen>30;
    }),'Observed depth cells must actually appear on the map');
    await lab.setViewportSize({width:390,height:850});
    assert.ok(await lab.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await lab.setViewportSize({width:1100,height:800});
    try{await checkImmersiveRendering(lab);}
    catch(error){
      const state=await lab.evaluate(()=>({
        title:window.wallLabProbe?.title,status:window.wallLabProbe?.status,
        depthFrames:window.wallLabProbe?.depthFrames,draws:window.wallLabProbe?.draws,
      })).catch(()=>null);
      throw Error(String(error)+'; Wall Lab state: '+JSON.stringify(state),{cause:error});
    }
  } finally {await lab.close();}
}
