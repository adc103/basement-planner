import { expect, it, vi } from 'vitest';
import { CanvasTexture, Sprite, Vector3 } from '@iwsdk/core';
import { DimensionHUD } from '../src/ui/dimension-hud';

it('keeps the exact same 8 canvases, textures, materials and geometries across 50 changing drag frames', () => {
  const ctx={measureText:vi.fn((s:string)=>({width:s.length*30})),clearRect:vi.fn(),beginPath:vi.fn(),roundRect:vi.fn(),fill:vi.fn(),stroke:vi.fn(),fillText:vi.fn()};
  const doc={createElement:vi.fn(()=>({width:0,height:0,getContext:()=>ctx}))};
  const hud=new DimensionHUD(8,doc as unknown as Document);
  const sprites=hud.root.children as Sprite[];
  const textures=sprites.map(s=>s.material.map as CanvasTexture);
  const materials=sprites.map(s=>s.material);
  const geometries=sprites.map(s=>s.geometry);
  const pos=new Vector3();
  const before=doc.createElement.mock.calls.length;
  for(let i=0;i<50;i++){
    hud.show(0,`${i} inches`,pos.set(i/100,1,0));
    hud.show(1,'Fixed',pos);
    hud.clearFrom(2);
    expect(hud.visibleCount).toBe(2);
    for(let j=0;j<8;j++){
      expect(sprites[j]!.material.map).toBe(textures[j]);
      expect(sprites[j]!.material).toBe(materials[j]);
      expect(sprites[j]!.geometry).toBe(geometries[j]);
    }
  }
  expect(doc.createElement.mock.calls.length-before).toBe(0);
  expect(ctx.fillText).toHaveBeenCalledTimes(51);
  hud.clearFrom(0);expect(hud.visibleCount).toBe(0);
  const dispose=vi.spyOn(textures[0]!,'dispose');
  hud.dispose();expect(dispose).toHaveBeenCalledOnce();
});
