import { HiddenRegionSchema } from '../src/core/plan';
import { INCH_M } from '../src/core/units';
import { describe, expect, it } from 'vitest';
import { shBasis } from '../src/core/shBake';
import { buildCutData, buildHiddenData, HIDDEN_SPLAT_CAP, HIDDEN_RADIUS_IN, HIDDEN_SH_DEGREE, FLOATS_PER_SPLAT } from '../src/core/cutSplatData';
import type { DecodedSplats } from '../src/core/hyperscapeSpz';
import type { VisRegion, VisWindow } from '../src/core/splatVisibility';

describe('baked view-dependent colour', () => {
  it('matches Spark\'s SH evaluation, term by term', () => {
    const [x, y, z] = [0.3, -0.5, 0.812403840463596];
    const xx = x * x, yy = y * y, zz = z * z, xy = x * y;
    const spark = [
      -0.4886025 * y, 0.4886025 * z, -0.4886025 * x,
      1.0925484 * x * y, -1.0925484 * y * z, 0.3153915 * (2 * zz - xx - yy), -1.0925484 * x * z, 0.5462742 * (xx - yy),
      -0.5900436 * y * (3 * xx - yy), 2.8906114 * xy * z, -0.4570458 * y * (4 * zz - xx - yy), 0.3731763 * z * (2 * zz - 3 * xx - 3 * yy),
      -0.4570458 * x * (4 * zz - xx - yy), 1.4453057 * z * (xx - yy), -0.5900436 * x * (xx - 3 * yy),
    ];
    const ours = shBasis(x, y, z);
    spark.forEach((v, i) => expect(ours[i]).toBeCloseTo(v, 5));
  });
});

// A 1 m hole in a wall along x at z = 0; eyes in front (z 0.2..5); splats behind.
const hole: VisWindow = { ox: 0, oz: 0, dx: 1, dz: 0, b0: -0.1, b1: 0.1, outline: [{ u: 0, v: 1 }, { u: 1, v: 1 }, { u: 1, v: 2 }, { u: 0, v: 2 }], eyeSide: 1 };
const region: VisRegion = { minX: -3, maxX: 3, minY: 0.7, maxY: 2.1, minZ: 0.2, maxZ: 5 };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function splats(centers: number[][], sh1?: number[]): DecodedSplats {
  const n = centers.length;
  return {
    count: n,
    degree: sh1 ? 1 : 0,
    centers: new Float32Array(centers.flat()),
    scales: new Float32Array(n * 3).fill(0.01),
    quats: new Float32Array(Array.from({ length: n }, () => [0, 0, 0, 1]).flat()),
    opacity: new Float32Array(n).fill(0.9),
    rgb: new Float32Array(n * 3).fill(0.5),
    sh: sh1 ? [new Float32Array(Array.from({ length: n }, () => sh1).flat())] : [],
    shMax: sh1 ? [1] : [],
  };
}

describe('cut-out data', () => {
  it('keeps what shows through the hole, farthest from it first', () => {
    // 0: just behind the hole, 1: in front (your side), 2: far behind the hole.
    const s = splats([[0.5, 1.5, -1], [0.5, 1.5, 2], [0.5, 1.5, -6]]);
    const out = buildCutData(s, identity, [hole], region);
    expect(out.length / FLOATS_PER_SPLAT).toBe(2);
    expect(out[2]).toBeCloseTo(-6); // first: the far one
    expect(out[FLOATS_PER_SPLAT + 2]).toBeCloseTo(-1);
    // Centre, opacity, rotation, scale carried over.
    expect([...out.slice(3, 11)].map((v) => +v.toFixed(3))).toEqual([0.9, 0, 0, 0, 1, 0.01, 0.01, 0.01]);
  });

  it('bakes the colour for the direction through the hole, never below zero', () => {
    // Straight behind the hole centre: seen along -z (eye to splat), so only the z band-1 term counts.
    const s = splats([[0.5, 1.5, -3]], [0, 0, 0, 0.4, -0.8, 0.2, 0, 0, 0]);
    const out = buildCutData(s, identity, [hole], region);
    const zTerm = 0.4886025 * -1; // C1 * z, z = -1
    expect(out[12]).toBeCloseTo(0.5 + zTerm * 0.4, 4);
    expect(out[13]).toBeCloseTo(Math.max(0, 0.5 + zTerm * -0.8), 4);
    expect(out[14]).toBeCloseTo(0.5 + zTerm * 0.2, 4);
  });
});

describe('bounded hidden portal data',()=>{
  const portal=HiddenRegionSchema.parse({id:'hidden',label:'Hidden',x:0,y:0,z:0,width:10,depth:10,height:10});
  it('excludes the removed region and points outside 200 inches and uses DC only',()=>{
    const s=splats([[0,5*INCH_M,0],[199*INCH_M,5*INCH_M,0],[201*INCH_M,5*INCH_M,0]], [1,1,1,1,1,1,1,1,1]);
    const data=buildHiddenData(s,identity,[portal]);
    expect(HIDDEN_RADIUS_IN).toBe(200);expect(HIDDEN_SH_DEGREE).toBe(0);
    expect(data.length).toBe(FLOATS_PER_SPLAT);
    expect(data[0]).toBeCloseTo(199*INCH_M);
    expect([...data.slice(12,15)]).toEqual([.5,.5,.5]);
  });
  it('caps packed splats by importance after filtering, then preserves back-to-front order',()=>{
    const n=HIDDEN_SPLAT_CAP+10;
    const s:DecodedSplats={count:n,degree:0,centers:new Float32Array(n*3),scales:new Float32Array(n*3).fill(.02),
      quats:new Float32Array(n*4),opacity:new Float32Array(n).fill(.2),rgb:new Float32Array(n*3).fill(.5),sh:[],shMax:[]};
    for(let i=0;i<n;i++){s.centers[i*3]=(30+i/n*20)*INCH_M;s.centers[i*3+1]=5*INCH_M;s.quats[i*4+3]=1;}
    s.opacity[n-1]=1;s.rgb[(n-1)*3]=.9;
    const data=buildHiddenData(s,identity,[portal]);
    expect(data.length).toBe(150_000*FLOATS_PER_SPLAT);
    expect(data[12]).toBeCloseTo(.9);
    expect(data[0]).toBeGreaterThan(data[data.length-FLOATS_PER_SPLAT]);
  });
});

it('filters giant stretched background Gaussians before the hidden portal cap',()=>{
 const n=HIDDEN_SPLAT_CAP+1,s:DecodedSplats={count:n,degree:0,centers:new Float32Array(n*3),scales:new Float32Array(n*3).fill(.8),quats:new Float32Array(n*4),opacity:new Float32Array(n).fill(.9),rgb:new Float32Array(n*3).fill(1),sh:[],shMax:[]};
 for(let i=0;i<n;i++){s.centers[i*3]=.8;s.centers[i*3+1]=.1;s.quats[i*4+3]=1;}
 s.scales.set([.01,.02,.03],(n-1)*3);s.rgb.set([.2,.3,.4],(n-1)*3);
 const region=HiddenRegionSchema.parse({id:'portal',label:'Hide',x:0,y:0,z:0,width:10,depth:10,height:10});
 const data=buildHiddenData(s,identity,[region]);expect(data.length).toBe(FLOATS_PER_SPLAT);expect(data[8]).toBeCloseTo(.01);expect(data[12]).toBeCloseTo(.2);
});
