import { afterEach, describe, expect, it, vi } from 'vitest';
import { Group, Vector3, XRMesh, XRPlane, type Entity } from '@iwsdk/core';
import { HeadGazeSurfaces } from '../src/capture/head-gaze';
import { roomState } from '../src/app/plan-space';
import { spaceSetupView } from '../src/plan/space-setup';
import { IDENTITY } from '../src/core/alignment';
import { buildAIContext, buildPhotoContext } from '../src/core/aiContext';
import { createEmptyPlan, FixtureSchema } from '../src/core/plan';
import { INCH_M } from '../src/core/units';

const gaze = { origin: new Vector3(0, 1.5, 0), dir: new Vector3(0, 0, -1) };
function mesh(label = 'couch', bounded = true, position = new Vector3(0, 0, -3)) {
  const object3D = new Group();
  object3D.position.copy(position);
  const values = { isBounded3D: bounded, semanticLabel: label, min: [-1, 0, -.5], max: [1, 2, .5], dimensions: [2, 2, 1] };
  return {
    object3D,
    getValue: (component: unknown, key: keyof typeof values) => component === XRMesh ? values[key] : undefined,
    getVectorView: (_component: unknown, key: keyof typeof values) => values[key],
  } as unknown as Entity;
}
afterEach(() => { roomState.ready = true; spaceSetupView.hidden = false; });

describe('physical scene grounding', () => {
  it('uses labelled table bounds without the flag and separates tabletop extents from full size',()=>{
    const surfaces=new HeadGazeSurfaces();
    expect(surfaces.hit([],gaze.origin,gaze.dir,IDENTITY,[mesh('table',false)])?.semanticLabel).toBe('table');
    const object3D=new Group();object3D.position.set(0,.75,0);
    const raw={semanticLabel:'table',polygon:[{x:-1,z:-.5},{x:1,z:-.5},{x:1,z:.5},{x:-1,z:.5}]};
    const table={object3D,getValue:(c:unknown)=>c===XRPlane?raw:null} as unknown as Entity;
    const tangent=new Vector3(0,.78,2);
    const pick=(x:number)=>surfaces.pointed([table],[],tangent,gaze.dir,new Vector3(x,.78,0),IDENTITY,1);
    expect(pick(0)?.scan?.surfaceSizeIn).toEqual([78.74,39.37]);
    expect(pick(1.5)?.scan).toBeUndefined();
    const dir=new Vector3(0,-1,0);
    const hit=surfaces.hit([table],gaze.origin,dir,IDENTITY);
    const photo=buildPhotoContext(createEmptyPlan(),IDENTITY,{origin:gaze.origin,dir},gaze.dir,hit);
    expect(photo.physicalHit?.surfaceSizeIn).toEqual([78.74,39.37]);
    expect(photo.physicalHit?.objectSizeIn).toBeUndefined();
    expect(surfaces.hit([table],gaze.origin,dir,IDENTITY,[],{getDepthInMeters:()=>.4})?.surfaceSizeIn).toBeUndefined();
  });

  it('associates only a coincident pointer hit with scan dimensions',()=>{
    const s=new HeadGazeSurfaces();
    const at=(z:number)=>s.pointed([],[mesh('table')],gaze.origin,gaze.dir,new Vector3(0,1.5,z),IDENTITY,4);
    expect(at(-2.5)?.scan?.semanticLabel).toBe('table');
    expect(at(-1)?.scan).toBeUndefined();
    expect(at(-1)?.point).toEqual([0,-39.37,59.06]);
  });

  it('picks the nearest bounded mesh in local coordinates with exact width/depth/height', () => {
    const box = mesh(), farther = mesh('table', true, new Vector3(0, 0, -5));
    const global = mesh('global', false, new Vector3(0, 0, -1));
    const depth = { getDepthInMeters: vi.fn(() => 2.5) };
    const surfaces = new HeadGazeSurfaces();
    const hit = surfaces.hit([], gaze.origin, gaze.dir, IDENTITY, [global, farther, box], depth)!;
    expect(hit.semanticLabel).toBe('couch');
    expect(hit.objectSizeIn).toEqual([2 / INCH_M, 1 / INCH_M, 2 / INCH_M]);
    expect(hit.distanceIn).toBeCloseTo(2.5 / INCH_M);
    expect(hit.point[2]).toBeCloseTo(1.5 / INCH_M);
    expect(depth.getDepthInMeters).toHaveBeenCalledTimes(5);
    expect(hit.depthCheck).toBe('consistent');
    const photo = buildPhotoContext(createEmptyPlan(), IDENTITY, gaze, gaze.dir, hit);
    expect(photo.centerHit).toMatchObject({ kind: 'surface', semanticLabel: 'couch', objectSizeIn: [78.74, 39.37, 78.74] });
  });

  it('withholds scan sizes at depth boundaries and occlusions',()=>{
    const sample=(getDepthInMeters:()=>number)=>new HeadGazeSurfaces().hit([],gaze.origin,gaze.dir,IDENTITY,[mesh()],{getDepthInMeters})!;
    const closer=sample(()=>1);
    expect(closer).toMatchObject({source:'depth',depthCheck:'conflict'});
    expect(closer.distanceIn).toBeCloseTo(1/INCH_M);
    expect(closer.semanticLabel).toBeUndefined();
    expect(closer.objectSizeIn).toBeUndefined();
    let i=0;
    const mixed=sample(()=>i++===0?1:2.5);
    expect(mixed.depthCheck).toBe('mixed');
    expect(mixed.objectSizeIn).toBeUndefined();
    expect(sample(()=>{throw Error('expired');}).depthCheck).toBe('unavailable');
  });

  it('keeps physical bounds behind virtual furniture separate and respects world scale',()=>{
    const plan=createEmptyPlan();
    plan.fixtures.push(FixtureSchema.parse({kind:'new',id:'virtual',category:'shelf',shape:'box',
      width:24,depth:12,height:80,x:0,y:-40,z:0,attachment:{kind:'floor'}}));
    const box=mesh();
    box.object3D!.scale.x=.5;
    const hit=new HeadGazeSurfaces().hit([],gaze.origin,gaze.dir,IDENTITY,[box]);
    const photo=buildPhotoContext(plan,IDENTITY,gaze,gaze.dir,hit);
    expect(photo.planHit).toMatchObject({origin:'planned',id:'virtual',fixtureSizeIn:[24,12,80]});
    expect(photo.physicalHit).toMatchObject({objectSizeIn:[39.37,39.37,78.74],depthCheck:'unavailable'});
    expect(photo.registration).toBe('head-direction-only');
  });

  it('falls back to valid center depth and never invents dimensions', () => {
    const surfaces = new HeadGazeSurfaces();
    const depth = { getDepthInMeters: vi.fn(() => 1.25) };
    const direction = new Vector3(0, -.6, -.8);
    const hit = surfaces.hit([], gaze.origin, direction, IDENTITY, [mesh('global', false)], depth)!;
    expect(depth.getDepthInMeters).toHaveBeenCalledWith(.5, .5);
    expect(hit.distanceIn).toBeCloseTo(1.25 / INCH_M);
    expect(hit.point[2]).toBeCloseTo(.75 / INCH_M);
    expect(hit.objectSizeIn).toBeUndefined();
    for (const n of [0, -1, NaN, Infinity, 16]) {
      expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], { getDepthInMeters: () => n })).toBeNull();
    }
    expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], { getDepthInMeters: () => { throw Error('expired'); } })).toBeNull();
    roomState.ready = false;
    expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], depth)).toBeNull();
  });

  it('converts detected centers into plan coordinates and omits absent detections', () => {
    const surfaces = new HeadGazeSurfaces();
    const transform = { theta: Math.PI / 2, tx: 1, tz: 2 };
    const box = mesh('table', true, new Vector3(1, 0, 3));
    const objects = surfaces.detectedObjects([mesh('global', false), box], transform);
    expect(objects).toHaveLength(1);
    expect(objects[0].center[0]).toBeCloseTo(1 / INCH_M);
    expect(objects[0].center[1]).toBeCloseTo(0);
    expect(objects[0].center[2]).toBeCloseTo(1 / INCH_M);
    const plan = createEmptyPlan();
    expect(buildAIContext(plan, [], null, null, objects).detectedObjects).toEqual([
      { id: objects[0].id, label: 'table', source: 'mesh', center: [39.37, 0, 39.37], size: [78.74, 39.37, 78.74],
        yaw: -1.5708, topIn: 78.74, footprint: [[19.69,39.37],[19.69,-39.37],[59.06,-39.37],[59.06,39.37]] },
    ]);
    expect(buildAIContext(plan, [], null)).not.toHaveProperty('detectedObjects');
    expect(buildAIContext(plan, [], null, null, [])).not.toHaveProperty('detectedObjects');
    roomState.ready = false;
    expect(surfaces.detectedObjects([box], transform)).toEqual([]);
  });
});
