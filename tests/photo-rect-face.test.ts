import {expect,it} from 'vitest';
import {PlannerTurn} from '../src/ai/planner-tools';
import {createPlanSession} from '../src/app/planSession';
import {measureRectFace} from '../src/core/photo-rect-face';
import {type Frame,type UV} from '../src/core/photo-measure';

// A screen tilted away from the camera, with a third of its depth returns wrong.
function scene(noise=true):{f:Frame;corners:UV[]}{
  const width=160,height=160,mm=new Uint16Array(width*height);
  const pose=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.5,0,1],projection=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,0];
  const depthAt=(u:number)=>2000/(1-.25*(2*u-1));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const d=depthAt((x+.5)/width);
    mm[y*width+x]=Math.round(noise&&(x*7+y*13)%3===0?d*(1+((x+y)%5-2)*.12):d);
  }
  const f:Frame={width,height,mm,pose,projection,transform:{theta:0,tx:0,tz:0},epoch:1,time:0,registered:true};
  // Image corners of a rectangle lying on that plane (x_cam = .25*… slope).
  const at=(x:number,y:number):UV=>{const z=2+.25*x;return [(x/z+1)/2,(1-y/z)/2];};
  return {f,corners:[at(-.8,.4),at(.8,.4),at(.8,-.4),at(-.8,-.4)]};
}

it('sizes a tilted rectangle whose depth is noisy',()=>{
  const {f,corners}=scene();
  const result=measureRectFace(f,corners,'photo');
  const [top,right]=result.sideSpansIn;
  expect(top!).toBeCloseTo(1.6*Math.hypot(1,.25)/.0254,-1);
  expect(right!).toBeCloseTo(.8/.0254,-1);
  expect(result.placement).toBe('supported');
});

it('refuses four corners that are not a rectangle',()=>{
  const {f,corners}=scene(false);
  expect(()=>measureRectFace(f,[corners[0]!,corners[1]!,[corners[2]![0]-.2,corners[2]![1]],corners[3]!],'photo'))
    .toThrow();
  expect(()=>measureRectFace(f,corners.slice(0,3),'photo')).toThrow('four corners');
});

it('falls back to the rectangle when the plane fit for a face fails',()=>{
  const {f,corners}=scene();
  // Too many bad returns for the plane fit.
  for(let i=0;i<f.mm.length;i+=3)f.mm[i]=Math.round(f.mm[i]!*1.3);
  const {store,review}=createPlanSession({storage:null});
  const turn=new PlannerTurn({plan:store.plan,marks:[],epoch:1,photos:[{blob:new Blob(['p']),frame:f,
    context:{registration:'xr-view',depthView:{width:160,height:160,target:[.5,.5],source:'view-center'}} as never}]},review,[]);
  const result=turn.execute({id:'1',type:'function',function:{name:'inspectPhotoRegion',
    arguments:JSON.stringify({photoIndex:0,view:'photo',face:true,outline:corners})}},()=>{});
  expect(result).toMatchObject({placement:'supported'});
  expect((result as {scope:string}).scope).toContain('rectangle');
});
