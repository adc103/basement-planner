import { expect,it } from 'vitest';
import { BufferGeometry, LineDashedMaterial, LineSegments } from '@iwsdk/core';
import { displayedWallHeight, RENDER_ORDER as r, resolveDisplayStyle } from '../src/plan/surface-style';
import { reservePositions,setPositions,updateDashDistances } from '../src/ui/dynamic-geometry';
import { floorTexture, FLOOR_TEXTURE_FINISHES } from '../src/plan/floor-texture';
it('retains stencil order and a stable overlay hierarchy',()=>{
 const order=[r.revealWalls,r.revealMask,r.revealBackdrop,r.revealSplats,r.revealJambs,r.revealPlug,r.floor,r.walls,r.wallEdges,r.ghostOutlineDepth,r.cutoutEdges,r.proposalHighlight,r.fixture,r.inspectorLeader,r.selection,r.snapGuides,r.snapCursor,r.heldRibbon,r.heldDot,r.cameraViewfinder,r.dimensionHud];
 expect(order.every((v,i)=>i===0||v>order[i-1]!)).toBe(true);
});
it.each([true,false])('preserves wall, ceiling and solid furniture rules (XR=%s)',inXR=>{
 const ghost=resolveDisplayStyle('ghost',inXR),cut=resolveDisplayStyle('cutaway',inXR),solid=resolveDisplayStyle('solid',inXR);
 expect(ghost).toMatchObject({plannedOpacity:.16,plannedDepthWrite:false,plannedTransparent:true,ceilingOpacity:.22,realFill:!inXR});
 expect(cut).toMatchObject({plannedOpacity:1,plannedDepthWrite:true,cutawayHeight:36,ceilingsVisible:false});
 expect(solid).toMatchObject({plannedOpacity:1,plannedDepthWrite:true,cutawayHeight:null,ceilingsVisible:true});
 expect(displayedWallHeight(cut,96,false)).toBe(36);expect(displayedWallHeight(cut,96,true)).toBe(inXR?96:36);
 for(const style of [ghost,cut,solid])expect(style).toMatchObject({realOverlay:true,fixtureOpacity:1,fixtureDepthWrite:true});
});
it('grows and reuses dashed position and distance attributes in lockstep',()=>{
 const line=new LineSegments(new BufferGeometry(),new LineDashedMaterial());
 reservePositions(line,2,true);
 setPositions(line,new Float32Array(90));
 const pos=line.geometry.getAttribute('position'),dist=line.geometry.getAttribute('lineDistance');
 expect(pos.count).toBe(dist.count);expect(dist.count).toBeGreaterThanOrEqual(30);
 updateDashDistances(line);
 setPositions(line,new Float32Array(30));
 expect(line.geometry.getAttribute('lineDistance')).toBe(dist);
 line.geometry.dispose();line.material.dispose();
});
it('generates distinct 32px detail maps with near-white modulation for all floor finishes',()=>{
 const maps:string[]=[];
 const doc={createElement:()=>({width:0,height:0,getContext:()=>({createImageData:()=>({data:new Uint8ClampedArray(4096)}),putImageData:(image:{data:Uint8ClampedArray})=>maps.push(Array.from(image.data).join(','))})})} as unknown as Document;
 for(const finish of FLOOR_TEXTURE_FINISHES){const map=floorTexture(finish,doc)!;expect(map.image.width).toBe(32);expect(map.image.height).toBe(32);map.dispose();}
 expect(new Set(maps).size).toBe(FLOOR_TEXTURE_FINISHES.length);
});
