// Exercise the replacement lab page and worker with synthetic depth only.
// The known 4 m room must be detected before any walls are added.
import assert from 'node:assert/strict';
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
  } finally {await lab.close();}
}
