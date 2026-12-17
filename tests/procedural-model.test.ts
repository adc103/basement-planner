import * as sandbox from '../src/plan/model-sandbox';
import { ContactShadow, Vector3, type Entity, type Group, type World } from '@iwsdk/core';
import { describe, expect, it, vi } from 'vitest';
import { BUILTIN_MODELS } from '../src/core/builtinModels';
import { OBJECT_PRESETS } from '../src/core/fixtures';
import { createEmptyPlan, FixtureSchema, parsePlan, WallSchema } from '../src/core/plan';
import { DeclarativeModelSchema, ProceduralModelSchema } from '../src/core/proceduralModel';
import { compileFixtureModel, disposeFixtureModel, FixtureModels } from '../src/plan/fixture-models';

const sample = {
  bounds: [32, 20, 60],
  materials: {
    grain: { finish: 'wood', color: '#815529', roughness: 0.8 },
    rail: { finish: 'metal', color: '#42565d', metalness: 0.65 },
    darkRail: { finish: 'metal', color: '#222d33', opacity: 0.6 },
  },
  parts: [
    { type: 'box', pos: [10, 0, 1], size: [6, 6, 2], material: 'grain', mirrorX: true },
    { type: 'cylinder', pos: [0, 0, 4], height: 8, radiusTop: 2, radiusBottom: 4, radialSegments: 8, material: 'darkRail' },
    { type: 'sphere', pos: [0, 0, 11], scale: [1, 2, 1], radius: 1, material: 'rail' },
    { type: 'extrude', shape: [[-8, -6], [8, -6], [8, 6], [-8, 6]], holes: [[[-4, -3], [4, -3], [4, 3], [-4, 3]]],
      depth: 1, bevel: 0.1, pos: [0, 0, 15], rot: [0, 0, 0.4], material: 'grain' },
    { type: 'sweep', profile: [1, 2], path: [[-6, 0, 1], [-6, 2, 14], [-4, 3, 16]], segments: 10, material: 'rail' },
    { type: 'sweep', profile: { radius: 1 }, path: [[3, 3, 3], [3, 6, 14], [4, 7, 16]], material: 'rail' },
  ],
};

describe('declarative fixture models', () => {
  it('loads old plans with an empty catalog and assigns schema-valid assets to standard presets', () => {
    const { models: _models, ...legacy } = createEmptyPlan();
    expect(parsePlan(legacy).models).toEqual({});
    for (const preset of OBJECT_PRESETS) if ('assetId' in preset) {
      expect(ProceduralModelSchema.safeParse(BUILTIN_MODELS[preset.assetId]).success, preset.id).toBe(true);
    }
    expect(OBJECT_PRESETS.find((preset) => preset.id === 'custom-box')).not.toHaveProperty('assetId');
  });

  it.each([[120, 0], [96, 72]])('faces wall fixtures outward along a wall ending at (%i, %i)', (x, y) => {
    const plan = createEmptyPlan();
    plan.nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x, y }];
    plan.walls = [WallSchema.parse({ id: 'w', a: 'a', b: 'b', height: 96, thickness: 6 })];
    const sides = [1, -1] as const;
    plan.fixtures = sides.map((side) => FixtureSchema.parse({
      id: `panel-${side}`, kind: 'new', shape: 'rect', category: 'panel', assetId: 'panel',
      x: 0, y: 0, z: 42, width: 16, depth: 1, height: 30,
      attachment: { kind: 'wall', wallId: 'w', offset: 60, side },
    }));
    const models = new FixtureModels();
    try {
      models.rebuild(plan, null);
      expect(models.rects.children).toHaveLength(2);
      const outward = new Vector3(-y, 0, x).normalize();
      for (const side of sides) {
        const front = models.rects.getObjectByName(`FixtureModel:panel-${side}`)!.getWorldDirection(new Vector3());
        expect(front.dot(outward)).toBeCloseTo(side);
      }
    } finally {
      models.dispose();
    }
  });

  it('accepts all primitives, holes and mirrorX while enforcing shape and geometry budgets', () => {
    expect(ProceduralModelSchema.parse(sample)).toEqual(sample);
    const box = sample.parts[0], cylinder = sample.parts[1], extrude = sample.parts[3], sweep = sample.parts[4];
    for (const model of [
      { ...sample, parts: Array.from({ length: 49 }, () => box) },
      { ...sample, parts: [{ ...cylinder, radialSegments: 50 }] },
      { ...sample, parts: [{ ...sweep, segments: 50 }] },
      { ...sample, parts: [{ ...sweep, path: Array.from({ length: 25 }, (_, i) => [0, 0, i]) }] },
      { ...sample, parts: [{ ...sweep, path: [[0, 0, 0], [0, 0, 0]] }] },
      { ...sample, parts: [{ ...extrude, holes: [[[8, 8], [8, 9], [9, 9]]] }] },
      { ...sample, parts: [{ ...extrude, shape: [[1, 1], [5, 5], [1, 5], [5, 1]] }] },
      { ...sample, parts: [{ ...box, material: 'unknown' }] },
      { ...sample, parts: [{ ...box, pos: [NaN, 0, 0] }] },
      { ...sample, bounds: [Infinity, 20, 60] },
    ]) expect(ProceduralModelSchema.safeParse(model).success).toBe(false);
  });

  it('strips metadata, normalizes shorthand hex and clamps small segment deviations', () => {
    const parsed = DeclarativeModelSchema.parse({...sample,name:'Furniture',materials:{oak:{color:'#abc',finish:'wood',label:'Oak'}},parts:[{type:'cylinder',radiusTop:2,radiusBottom:3,height:10,radialSegments:17,pos:[0,0,5],material:'oak',name:'leg'}]});
    expect(parsed).not.toHaveProperty('name');
    expect(parsed.materials.oak).toEqual({color:'#aabbcc',finish:'wood'});
    expect(parsed.parts[0]).toMatchObject({radialSegments:16});
    expect(parsed.parts[0]).not.toHaveProperty('name');
  });
  it('bakes all primitives into finite buffers per finish and disposes each merged geometry once', () => {
    const model = DeclarativeModelSchema.parse(sample);
    for (const part of model.parts) {
      const compiled = compileFixtureModel({ ...model, parts: [part] });
      const geometry = compiled.get(model.materials[part.material].finish)!.geometry;
      const points = geometry.getAttribute('position');
      expect(points.count, part.type).toBeGreaterThan(0);
      for (const name of ['position', 'normal', 'uv', 'color', 'partStyle']) {
        const attr = geometry.getAttribute(name);
        expect(attr.count, part.type).toBe(points.count);
        expect(attr.array.every(Number.isFinite), part.type).toBe(true);
      }
      if (part.type === 'box') {
        geometry.computeBoundingBox();
        expect(geometry.boundingBox?.min.x).toBe(-13);
        expect(geometry.boundingBox?.max.x).toBe(13);
      }
      disposeFixtureModel(compiled);
    }
    const compiled = compileFixtureModel(model);
    expect([...compiled.keys()]).toEqual(['wood', 'metal']);
    expect(compiled.get('metal')!.translucent).toBe(false);
    const spies = [...compiled.values()].map(({ geometry }) => vi.spyOn(geometry, 'dispose'));
    disposeFixtureModel(compiled);
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
  });
});

it('renders pending script bounds and reuses the placeholder through a move, then swaps at the edited pose', async()=>{
  const plan=createEmptyPlan();
  plan.models['pending-model']={kind:'script',bounds:[24,18,30],code:'add(new THREE.BoxGeometry(24,18,30));'};
  plan.fixtures.push(FixtureSchema.parse({id:'pending',kind:'new',shape:'box',category:'table',x:10,y:20,z:3,width:24,depth:18,height:30,yaw:.25,attachment:{kind:'floor'},assetId:'pending-model'}));
  const commands:sandbox.ModelCommand[]=[{type:'box',args:[24,18,30],matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,15,1],style:{color:'#aabbcc',finish:'wood'},mirrorX:false}];
  let complete!: (commands:sandbox.ModelCommand[])=>void;
  const job=new Promise<sandbox.ModelCommand[]>(r=>{complete=r;});
  const prepare=vi.spyOn(sandbox,'prepareModelScript').mockReturnValue(job);
  const prepared=vi.spyOn(sandbox,'preparedCommands').mockReturnValue(undefined);
  const models=new FixtureModels();
  try {
    models.rebuild(plan,null);
    const loading=models.boxes.getObjectByName('FixtureLoading:pending')!;
    expect(loading.position.toArray()).toEqual([.254,.07619999999999999,.508]);
    expect(loading.getObjectByName('Loading fixture fill')?.scale.toArray()).toEqual([24*.0254,30*.0254,18*.0254]);
    expect(models.hasVisual('pending')).toBe(true);
    const moved={...plan,fixtures:[{...plan.fixtures[0],x:40,y:50,yaw:1,width:32} as typeof plan.fixtures[0]]};
    models.rebuild(moved,null);
    expect(models.boxes.getObjectByName('FixtureLoading:pending')).toBe(loading);
    expect(loading.rotation.y).toBe(-1);
    expect(loading.position.x).toBeCloseTo(40*.0254);
    expect(prepare).toHaveBeenCalledOnce();
    prepared.mockReturnValue(commands);complete(commands);
    await job;await Promise.resolve();await Promise.resolve();
    models.rebuild(moved,null);
    expect(models.boxes.getObjectByName('FixtureLoading:pending')).toBeUndefined();
    const solid=models.boxes.getObjectByName('FixtureModel:pending')!;
    expect(solid.position.x).toBeCloseTo(40*.0254);
    expect(solid.rotation.y).toBe(-1);
    expect(solid.children[0].scale.x).toBeCloseTo(32*.0254/24);
  } finally {models.dispose();prepare.mockRestore();prepared.mockRestore();}
});

it('keeps the fixture at its edited elevation across native shadow transitions', () => {
  const plan = createEmptyPlan(), retain = createEmptyPlan();
  const f = FixtureSchema.parse({id:'lift',kind:'new',shape:'box',category:'table',x:10,y:20,z:0,
    width:24,depth:18,height:30,yaw:0,attachment:{kind:'floor'}});
  plan.fixtures.push(f);
  let group!: Group;
  const components = new Map<unknown, Record<string, unknown>>();
  const world = { createTransformEntity(object: Group) {
    group = object;
    return {
      active:true, dispose() {},
      hasComponent: (key: unknown) => components.has(key),
      addComponent: (key: unknown, data: Record<string, unknown>) => components.set(key,data),
      removeComponent: (key: unknown) => components.delete(key),
      getVectorView: (key: unknown, name: string) => components.get(key)![name],
      getValue: (key: unknown, name: string) => components.get(key)![name],
      setValue(key: unknown, name: string, value: number) { components.get(key)![name] = value; },
    };
  }} as unknown as World;
  const models = new FixtureModels(world, {} as Entity);
  try {
    for (const z of [0,3,9,12,3,0]) {
      f.z = z;
      models.rebuild(plan,retain,true);
      const body = group.getObjectByName('Loading fixture fill')!;
      expect(group.position.y + body.position.y).toBeCloseTo(z * 0.0254);
      expect(components.has(ContactShadow)).toBe(z < 10);
      if (z === 3) expect(components.get(ContactShadow)?.opacity).toBeCloseTo(0.2695);
    }
  } finally { models.dispose(); }
});
