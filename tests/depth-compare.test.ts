import {describe,expect,it,vi} from 'vitest';
import {compareShot,depthText,gridText,marks,photoDepth} from '../src/ai/depth-compare.js';
import {defaultAIConfig} from '../src/ai/config.js';
import type {Frame} from '../src/core/photo-measure.js';

// A level camera 1.5 m up, facing a flat wall 2 m away.
function wall():Frame{
  const width=128,height=96;
  return {width,height,mm:new Uint16Array(width*height).fill(2000),registered:true,
    projection:[1,0,0,0,0,4/3,0,0,0,0,-1,-1,0,0,-.2,0],
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1.5,0,1],transform:{theta:0,tx:0,tz:0},epoch:0,time:0};
}

describe('depth comparison inputs',()=>{
  it('lays depth over the photo as a grid of inches',()=>{
    const rows=gridText(photoDepth(wall(),64,48)!).split('\n').slice(2);
    expect(rows).toHaveLength(48);
    expect(rows[0]!.split(' ')).toEqual(Array(64).fill('79'));
  });
  it('places marks by height, side and distance',()=>{
    const list=marks(photoDepth(wall(),64,48)!);
    expect(list).toHaveLength(80);
    expect(list.every(m=>m.forward===79)).toBe(true);
    expect(list[0]!.right).toBeLessThan(0);
    expect(list[0]!.height).toBeGreaterThan(list[79]!.height);
  });
  it('gives a small box at full detail and thins a large one',()=>{
    const d=photoDepth(wall(),128,96)!;
    expect(depthText(d,0,0,.1,.1).split('\n').slice(1)).toHaveLength(10);
    const all=depthText(d,0,0,1,1,3072).split('\n').slice(1);
    expect(all).toHaveLength(48);
    expect(all[0]!.split(': ')[1]!.split(' ')).toEqual(Array(64).fill('79'));
  });
  it('lets the model ask for depth before it answers',async()=>{
    const seen:string[]=[];
    let asked=false;
    const complete=vi.fn(async(messages:{role:string;content:unknown}[],_s,_l,_t,batch?:{calls:unknown[]})=>{
      if(batch&&!asked){asked=true;batch.calls.push({id:'1',type:'function',function:{name:'readDepth',arguments:'{"left":0,"top":0,"right":0.1,"bottom":0.1}'}});return '';}
      for(const m of messages)if(m.role==='tool')seen.push(String(m.content));
      return '{}';
    });
    vi.stubGlobal('createImageBitmap',vi.fn().mockRejectedValue(Error('no canvas')));
    const jpeg=new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'});
    const {trials}=await compareShot(defaultAIConfig('openrouter'),{photo:jpeg,frame:wall(),question:'how big?'},
      new AbortController().signal,undefined,(()=>({complete,answeredBy:'m'})) as never);
    vi.unstubAllGlobals();
    expect(trials.at(-1)!.reads).toEqual(['0,0,0.1,0.1']);
    expect(seen.at(-1)).toContain('v=');
  });
  it('keeps going when one method fails',async()=>{
    const complete=vi.fn().mockRejectedValueOnce(Error('busy')).mockResolvedValue('{}');
    vi.stubGlobal('createImageBitmap',vi.fn().mockRejectedValue(Error('no canvas')));
    const jpeg=new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'});
    const {trials}=await compareShot(defaultAIConfig('openrouter'),{photo:jpeg,frame:wall(),question:'how big?'},
      new AbortController().signal,undefined,(()=>({complete,answeredBy:'m'})) as never);
    vi.unstubAllGlobals();
    expect(trials.map(t=>t.method)).toEqual(['photo only','depth picture','number grid','numbered marks','full depth','depth on request']);
    expect(trials.map(t=>!!t.error)).toEqual([true,true,false,true,false,false]);
  });
});
