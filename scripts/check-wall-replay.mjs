// Exercise the replacement lab page and worker with synthetic depth only.
// The known 4 m room must be detected before any walls are added.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';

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
    const device=new IWER.XRDevice(IWER.metaQuest3);
    device.installRuntime({forceInstall:true});
    device.position.set(0,1.6,0);
    device.quaternion.set(0,0,0,1);
    const probe=window.wallLabProbe={device,draws:0,status:''};
    const draw=WebGL2RenderingContext.prototype.drawElements;
    WebGL2RenderingContext.prototype.drawElements=function(...args){
      probe.draws++;
      return draw.apply(this,args);
    };
    const text=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(value,...args){
      if(this.canvas.width===1200&&this.canvas.height===600&&args[1]===163)probe.status=String(value);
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
  await lab.evaluate(()=>window.wallLabProbe.device.activeSession.end());
  await lab.waitForFunction(()=>!document.querySelector('#start').disabled,{},{timeout:5000});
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
    assert.ok(Number(summary.match(/(\d+) measured surfaces/)?.[1])>=3,summary);
    assert.match(summary,/0 added walls/);
    assert.ok(await lab.locator('#map').evaluate(canvas=>{
      const rgba=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      let seen=0;
      for(let i=0;i<rgba.length;i+=4)if(rgba[i]===156&&rgba[i+1]===170&&rgba[i+2]===165)seen++;
      return seen>30;
    }),'Observed wall segments must actually appear on the map');
    await lab.setViewportSize({width:390,height:850});
    assert.ok(await lab.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await lab.setViewportSize({width:1100,height:800});
    await checkImmersiveRendering(lab);
  } finally {await lab.close();}
}
