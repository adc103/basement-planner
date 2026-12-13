import { expect, it, vi } from 'vitest';
import { CanvasTexture, LinearMipmapLinearFilter, Euler, Group, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from '@iwsdk/core';
import { DimensionHUD, dimensionHUDScale } from '../src/ui/dimension-hud';

it('keeps the exact same 8 canvases, textures, materials and geometries across 50 changing drag frames', () => {
  const ctx={measureText:vi.fn((s:string)=>({width:s.length*30})),clearRect:vi.fn(),beginPath:vi.fn(),roundRect:vi.fn(),fill:vi.fn(),stroke:vi.fn(),fillText:vi.fn()};
  const doc={createElement:vi.fn(()=>({width:0,height:0,getContext:()=>ctx}))};
  const hud=new DimensionHUD(8,doc as unknown as Document);
  const sprites=hud.root.children as Mesh<import('@iwsdk/core').PlaneGeometry, MeshBasicMaterial>[];
  const textures=sprites.map(s=>s.material.map as CanvasTexture);
  for(const texture of textures){expect(texture.generateMipmaps).toBe(true);expect(texture.minFilter).toBe(LinearMipmapLinearFilter);expect(texture.anisotropy).toBe(4);}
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


it('smoothly clamps distance scale from 1x at 1.5 metres to 2.2x at 6 metres',()=>{
  expect(dimensionHUDScale(0)).toBe(1);
  expect(dimensionHUDScale(1.5)).toBe(1);
  expect(dimensionHUDScale(3.75)).toBeCloseTo(1.6);
  expect(dimensionHUDScale(6)).toBeCloseTo(2.2);
  expect(dimensionHUDScale(100)).toBeCloseTo(2.2);
  expect(dimensionHUDScale(2)).toBeLessThan(dimensionHUDScale(4));
});

it('rescales existing world-space labels as the viewer moves without repainting or allocating textures',()=>{
  const ctx={measureText:vi.fn(()=>({width:120})),clearRect:vi.fn(),beginPath:vi.fn(),roundRect:vi.fn(),fill:vi.fn(),stroke:vi.fn(),fillText:vi.fn()};
  const doc={createElement:vi.fn(()=>({width:0,height:0,getContext:()=>ctx}))};
  const hud=new DimensionHUD(1,doc as unknown as Document);
  const parent=new Group();parent.position.set(0,0,-4);parent.add(hud.root);
  const viewer=new Group();viewer.position.set(0,0,2);
  hud.show(0,'Far callout',new Vector3(),.065);
  const sprite=hud.root.children[0] as Mesh<import('@iwsdk/core').PlaneGeometry, MeshBasicMaterial>,texture=sprite.material.map;
  const width=sprite.scale.x;
  hud.updateScale(viewer);
  expect(sprite.scale.y).toBeCloseTo(.065*2.2);
  expect(sprite.scale.x).toBeCloseTo(width*2.2);
  viewer.position.set(0,0,-3);hud.updateScale(viewer);
  expect(sprite.scale.y).toBeCloseTo(.065);
  expect(sprite.scale.x).toBeCloseTo(width);
  expect(sprite.material.map).toBe(texture);
  expect(doc.createElement).toHaveBeenCalledOnce();
  expect(ctx.fillText).toHaveBeenCalledOnce();
  hud.dispose();
});

it('wraps the full Apply message in a padded, bounded high-resolution toast', () => {
  const ctx = {
    measureText: (text: string) => ({ width: text.length * 38 }),
    clearRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(),
    fillText: vi.fn((_line: string, _x: number, _y: number) => {}),
  };
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  const hud = new DimensionHUD(1, doc as unknown as Document, 0);
  const text = 'Proposal applied. Undo restores the previous plan.';
  try {
    hud.show(0, text, new Vector3(), .046, .64);
    const calls = ctx.fillText.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.map(([line]) => line).join(' ')).toBe(text);
    const mesh = hud.root.children[0] as Mesh<import('@iwsdk/core').PlaneGeometry, MeshBasicMaterial>;
    const pixels = mesh.material.map!.repeat.x * 2048;
    for (const [line, padding] of calls) {
      expect(pixels - 2 * padding).toBeGreaterThanOrEqual(ctx.measureText(line).width);
      expect(padding).toBeGreaterThan(24);
    }
    const sprite = hud.root.children[0] as Mesh<import('@iwsdk/core').PlaneGeometry, MeshBasicMaterial>;
    expect(sprite.scale.x).toBeLessThanOrEqual(.64);
    expect(sprite.scale.y).toBeCloseTo(.046 * calls.length);
    expect((sprite.material.map!.image as HTMLCanvasElement).width).toBe(2048);
  } finally { hud.dispose(); }
});

it('faces the viewer with clamped pitch and zero roll regardless of headset or parent roll', () => {
  const ctx = {
    measureText: (text: string) => ({ width: text.length * 40 }), clearRect: vi.fn(),
    beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn(),
  };
  const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
  const hud = new DimensionHUD(1, doc as unknown as Document);
  const viewer = new Group();
  viewer.position.set(1, 3, 1);
  const label = hud.root.children[0] as Mesh<import('@iwsdk/core').PlaneGeometry, MeshBasicMaterial>;
  const text = 'Updated Farmhouse coffee table';
  try {
    hud.root.rotation.z = .4;
    hud.show(0, text, new Vector3());
    hud.updateScale(viewer);
    const orientation = label.getWorldQuaternion(new Quaternion());
    const angles = new Euler().setFromQuaternion(orientation, 'YXZ');
    expect(angles.x).toBeCloseTo(-25 * Math.PI / 180);
    expect(angles.y).toBeCloseTo(Math.PI / 4);
    expect(angles.z).toBeCloseTo(0);
    viewer.rotation.z = .9;
    hud.updateScale(viewer);
    expect(label.getWorldQuaternion(new Quaternion()).angleTo(orientation)).toBeLessThan(1e-7);
    expect(ctx.fillText).toHaveBeenCalledWith(text, 40, expect.any(Number));
    expect(label.material.map!.repeat.x * 2048).toBeGreaterThanOrEqual(ctx.measureText(text).width + 80);
    const dispose = vi.spyOn(label.geometry, 'dispose');
    hud.dispose();
    expect(dispose).toHaveBeenCalledOnce();
  } finally { hud.dispose(); }
});
