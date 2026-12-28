import { floorLook } from '../src/core/finishes';
import { Vector3 } from '@iwsdk/core';
import { FixtureModels } from '../src/plan/fixture-models';
import { describe, expect, it } from 'vitest';
import { buildAIContext, buildPhotoContext, buildViewerContext } from '../src/core/aiContext';
import { addOpening, addWallBetween, placeFixture, rectCutout, wallEnds, wallLength } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { applyProposal, ProposalReview } from '../src/core/proposal';
import { IDENTITY } from '../src/core/alignment';
import { materialTakeoff } from '../src/core/takeoff';
import { renderPlanSvg, FINISH_COLORS } from '../src/core/plan2d';
import { floorRegions } from '../src/core/flooring';
import { findRoomFaces } from '../src/core/rooms';
import { PlanStore } from '../src/core/store';
import { proposalHighlightPositions } from '../src/plan/plan-view';

const model = { bounds: [24, 20, 30], materials: { oak: { color: '#af8966', finish: 'wood' } },
  parts: [{ type: 'box', size: [24, 20, 30], pos: [0, 0, 15], material: 'oak' }] };
const fixture = { id: 'desk', kind: 'new', shape: 'box', category: 'table', label: 'Desk', x: 50, y: 55, z: 0, width: 24, depth: 20, height: 30,
  attachment: { kind: 'floor' } };
const proposal = (...changes: unknown[]) => ({ summary: 'Design the utility room', changes });
const dims = { height: 96, thickness: 4.5 };
const frame = [{ x: 0, y: 0 }, { x: 144, y: 0 }, { x: 144, y: 120 }, { x: 0, y: 120 }];
const enclosingWalls = frame.map((a, i) => ({ kind: 'addWall', a, b: frame[(i + 1) % frame.length] }));
const cutout = (wallId: string) => ({ kind: 'addCutout', wallId, points: rectCutout({ u: 24, v: 30 }, { u: 60, v: 68 }) });

function setupWall() {
  const store = new PlanStore(createEmptyPlan());
  const wall = store.edit('Real wall', (draft) =>
    addWallBetween(draft, { x: 0, y: 0 }, { x: 144, y: 0 }, { ...dims, kind: 'existing' }))!;
  return { store, wall };
}

describe('Phase 2 proposal edits', () => {
  it('moves, lengthens, changes thickness and deletes a wall with its attached pieces', () => {
    const { store, wall } = setupWall();
    const first = applyProposal(store.plan, proposal(
      { kind:'patchWall',id:wall,patch:{dx:6,dy:-12}}, { kind:'patchWall',id:wall,patch:{length:156}},
      { kind:'patchWall',id:wall,patch:{thickness:6}}, cutout(wall),
    ));
    expect(wallEnds(first, first.walls[0])).toMatchObject({ a: { x: 6, y: -12 }, b: { x: 162, y: -12 } });
    expect(first.walls[0].thickness).toBe(6);
    expect(wallLength(first, first.walls[0])).toBe(156);
    const afterDeletion = applyProposal(first, proposal({ kind: 'deleteWall', id: wall }));
    expect(afterDeletion.walls).toHaveLength(0);
    expect(afterDeletion.cutouts).toHaveLength(0);
    expect(store.plan.walls[0].thickness).toBe(dims.thickness);
  });

  it('validates opening ranges and collisions, then moves, resizes, flips and deletes', () => {
    const { store, wall } = setupWall();
    const door = store.edit('Doors', (draft) => {
      addOpening(draft, { wallId: wall, type: 'door', width: 30, height: 80, offset: 110 });
      return addOpening(draft, { wallId: wall, type: 'door', width: 30, height: 80, offset: 24 });
    })!;
    for (const offset of [-10, 110]) {
      expect(() => applyProposal(store.plan, proposal({ kind:'patchOpening',id:door,patch:{offset:offset}}))).toThrow(/outside the wall or overlaps/);
    }
    const after = applyProposal(store.plan, proposal(
      { kind:'patchOpening',id:door,patch:{offset:48}}, { kind:'patchOpening',id:door,patch:{width:36}}, { kind:'patchOpening',id:door,patch:{flip:true}},
    ));
    expect(after.openings.find((opening) => opening.id === door)).toMatchObject({ offset: 48, width: 36, hinge: 'b', swing: 'right' });
    expect(applyProposal(after, proposal({ kind: 'deleteOpening', id: door })).openings.some(({ id }) => id === door)).toBe(false);
  });

  it('names a newly enclosed room and configures its ceiling by proposal-local reference', () => {
    const base = createEmptyPlan();
    base.settings.joistHeight = 94;
    const after = applyProposal(base, proposal(...enclosingWalls,
      { kind: 'upsertRoom', ref: 'gym', name: 'Gym', seed: { x: 48, y: 50 }, finish: 'lvp' },
      { kind:'patchRoom',id:'gym',patch:{ceilingType: 'drop', ceilingHeight: 102, ceilingPaint: 'white'}},
    ));
    const room = after.rooms[0];
    expect(room).toMatchObject({ name: 'Gym', finish: 'lvp', ceilingType: 'drop', ceilingHeight: 94, ceilingPaint: 'white' });
    expect(applyProposal(after, proposal({ kind: 'upsertRoom', id: room.id, seed: room.seed, name: 'Workshop' })).rooms[0].name).toBe('Workshop');
    expect(() => applyProposal(base, proposal({ kind: 'upsertRoom', name: 'Outside', seed: { x: 48, y: 50 } }))).toThrow(/enclosed/);
  });

  it('defines and assigns a model, restyles a fixture, and validates cutouts before adding or deleting them', () => {
    const { store, wall } = setupWall();
    const review = new ProposalReview();
    review.propose(store.plan, proposal({ kind: 'defineModel', id: 'new-desk', model },
      { kind: 'placeFixture', fixture: { ...fixture, assetId: 'new-desk' } }, cutout(wall)));
    const preview = review.previewPlan!;
    const cut = preview.cutouts[0];
    expect(review.changedCutouts).toEqual(new Set([cut.id]));
    expect(proposalHighlightPositions(preview, review).length).toBeGreaterThan(0);
    review.previewCompareMode = 'before';
    expect(review.effectivePlan(store.plan)).toBe(store.plan);
    expect(review.previewPlan).toBe(preview);
    const edited = applyProposal(preview, proposal({ kind: 'patchFixture', id: 'desk', patch: { label: 'Storage',
      category: 'storage', kind: 'real', assetId: 'storage', materialId: 'matte-white' } }, { kind: 'deleteCutout', id: cut.id }));
    expect(edited.fixtures[0]).toMatchObject({ label: 'Storage', kind: 'real', category: 'storage', assetId: 'storage', materialId: 'matte-white' });
    expect(edited.cutouts).toHaveLength(0);
    expect(applyProposal(edited, proposal({ kind: 'deleteFixture', id: 'desk' })).fixtures).toHaveLength(0);
    expect(() => applyProposal(store.plan, proposal({ kind: 'placeFixture', fixture: { ...fixture, assetId: 'missing-desk' } }))).toThrow(/undefined/);
    expect(() => applyProposal(store.plan, proposal({ ...cutout(wall), points: rectCutout({ u: -3, v: 30 }, { u: 60, v: 68 }) }))).toThrow(/inside a real wall/);
  });

  it('protects locked targets and connected locked geometry atomically', () => {
    const { store, wall } = setupWall();
    const adjacent = store.edit('Lock corner', (draft) => {
      const id = addWallBetween(draft, frame[1], frame[2], dims)!;
      draft.walls.find((item) => item.id === id)!.locked = true;
      return id;
    })!;
    const base = store.plan;
    expect(() => applyProposal(base, proposal({ kind: 'deleteWall', id: adjacent }))).toThrow(/unlocked/);
    expect(() => applyProposal(base, proposal({ kind:'patchWall',id:wall,patch:{length:156}}))).toThrow(/locked geometry/);
    expect(() => applyProposal(base, proposal({ kind:'patchWall',id:wall,patch:{dx:6,dy:0}}))).toThrow(/locked geometry/);
    expect(base.walls).toHaveLength(2);
    expect(wallLength(base, base.walls[0])).toBe(144);
  });
});

describe('Phase 2 AI context', () => {
  it('represents takeoff, anonymous floor faces, ceiling and cutout clearance with recent custom details', () => {
    const { store, wall } = setupWall();
    const framed = applyProposal(store.plan, proposal(...enclosingWalls.slice(1), cutout(wall),
      { kind: 'defineModel', id: 'custom-desk', model }, { kind: 'placeFixture', fixture: { ...fixture, assetId: 'custom-desk' } },
    ));
    const unnamed = buildAIContext(framed, [], null);
    expect(unnamed.unnamedRooms).toHaveLength(1);
    expect(unnamed.unnamedRooms[0].areaSqFt).toBeCloseTo(findRoomFaces(framed)[0].areaSqFt, 1);
    const snapshot = new PlanStore(framed);
    snapshot.edit('Joists and soffit', (draft) => {
      draft.settings.joistHeight = 96;
      placeFixture(draft, { shape: 'box', kind: 'new', category: 'soffit', x: 70, y: 40, z: 83, width: 20, depth: 10, height: 13, attachment: { kind: 'floor' } });
    });
    const named = applyProposal(snapshot.plan, proposal(
      { kind: 'upsertRoom', name: 'Workshop', seed: { x: 45, y: 45 }, finish: 'lvp', ref: 'workshop' },
      { kind:'patchRoom',id:'workshop',patch:{ceilingType: 'drywall', ceilingHeight: 94, ceilingPaint: 'gray'}},
    ));
    const context = buildAIContext(named, [], { kind: 'fixture', id: 'desk' });
    expect(context.unnamedRooms).toEqual([]);
    expect(context.ceiling).toMatchObject({ joistHeight: 96, rooms: [{ ceilingType: 'drywall', ceilingHeight: 94, ceilingPaint: 'gray' }], soffits: [{ bottom: 83 }] });
    expect(context.cutouts[0]).toMatchObject({ wallId: wall, offset: 24, width: 36, height: 38, bottom: 30 });
    expect(context.takeoff).toMatchObject({ studs: expect.any(Number), plateFeet: expect.any(Number), drywallSheets: expect.any(Number), flooring: [{ finish: 'lvp' }] });
    expect(context.models.find(({ id }) => id === 'custom-desk')).toMatchObject({ bounds: [24, 20, 30], partCount: 1, parts: model.parts });
    expect(context.models.find(({ id }) => id === 'couch')).not.toHaveProperty('parts');
    expect(unnamed.models.find(({ id }) => id === 'custom-desk')).toHaveProperty('parts');
  });
});


describe('Architecture B contextual flooring and orientation', () => {
  it('uses viewer heading and gaze in plan inches, including unnamed seeds', () => {
    const plan = applyProposal(createEmptyPlan(), proposal(...enclosingWalls));
    const viewer=buildViewerContext(plan,IDENTITY,{origin:{x:1,y:1.6,z:1},dir:{x:0,y:0,z:-1}});
    expect(viewer.position).toEqual([39.37,39.37,62.99]);
    expect(viewer.forward).toEqual([0,-1]);
    expect(viewer.right).toEqual([1,0]);
    expect(viewer.facingViewerYaw).toBe(0);
    expect(Math.abs(viewer.awayFromViewerYaw)).toBeCloseTo(Math.PI);
    expect(viewer.inFrontPoint[0]).toBeCloseTo(39.37);
    expect(viewer.inFrontPoint[1]).toBeGreaterThanOrEqual(18);
    expect(viewer.inFrontPoint[1]).toBeLessThan(39.37);
    const nearWall = buildViewerContext(plan, IDENTITY, {origin:{x:1,y:1.6,z:0.15},dir:{x:0,y:0,z:-1}});
    expect(nearWall.inFrontPoint[1]).toBeGreaterThan(nearWall.position[1]);
    expect(nearWall.inFrontPoint[1]).toBeGreaterThanOrEqual(18);
    const east = buildViewerContext(createEmptyPlan(), IDENTITY, {origin:{x:0,y:1.6,z:0},dir:{x:1,y:0,z:0}});
    expect(east.inFrontPoint).toEqual([60,0]);
    expect(east.facingViewerYaw).toBeCloseTo(Math.PI / 2, 3);
    expect(east.awayFromViewerYaw).toBeCloseTo(-Math.PI / 2);
    const models = new FixtureModels();
    try {
      const furniture = applyProposal(createEmptyPlan(), proposal(
        {kind:'placeFixture', fixture:{...fixture, id:'toward', assetId:'table', yaw:east.facingViewerYaw}},
        {kind:'placeFixture', fixture:{...fixture, id:'away', assetId:'table', yaw:east.awayFromViewerYaw}}
      ));
      models.rebuild(furniture, null);
      const heading = new Vector3(1,0,0);
      expect(models.boxes.getObjectByName('FixtureModel:toward')!.getWorldDirection(new Vector3()).dot(heading)).toBeCloseTo(-1);
      expect(models.boxes.getObjectByName('FixtureModel:away')!.getWorldDirection(new Vector3()).dot(heading)).toBeCloseTo(1);
    } finally { models.dispose(); }
    expect(viewer.unnamedRoomSeed).not.toBeNull();
    expect(viewer.lookingAt?.kind).toBe('wall');
    expect(buildAIContext(plan,[],null,viewer).viewer).toEqual(viewer);
  });
  it('grounds each photo in head-gaze position, fixture dimensions and nearer environment elevation', () => {
    const plan = applyProposal(createEmptyPlan(), proposal({kind:'placeFixture', fixture:{...fixture, id:'photo-table', x:0,y:-48,z:0,width:40,depth:24,height:30}}));
    const gaze = {origin:{x:0,y:1.6,z:0},dir:{x:0,y:-Math.SQRT1_2,z:-Math.SQRT1_2}};
    const photo = buildPhotoContext(plan, IDENTITY, gaze, {x:0,y:0,z:-1});
    expect(photo.cameraPosition).toEqual([0,0,62.99]);
    expect(photo.lookDirection).toEqual([0,-1]);
    expect(photo.centerHit).toMatchObject({kind:'fixture',id:'photo-table',fixtureSizeIn:[40,24,30]});
    const env = {kind:'surface' as const,point:[0,-20,42] as [number,number,number],distanceIn:29};
    expect(buildPhotoContext(plan,IDENTITY,gaze,{x:0,y:0,z:-1},env).centerHit).toEqual(env);
    expect(buildPhotoContext(plan,IDENTITY,gaze,{x:0,y:0,z:-1},{...env,distanceIn:200}).centerHit).toEqual(photo.centerHit);
  });
  it('finishes unnamed faces and falls back to hull for a gapped room', () => {
    for(const walls of [enclosingWalls,enclosingWalls.slice(0,3)]){
      const plan=applyProposal(createEmptyPlan(),proposal(...walls));
      const review=new ProposalReview();
      review.propose(plan,proposal({kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:true}}));
      expect(review.previewPlan?.settings.defaultFloorFinish).toBe('lvp');
      expect(floorRegions(review.previewPlan!)).toMatchObject([{finish:'lvp',areaSqFt:expect.any(Number)}]);
      expect(floorRegions(review.previewPlan!)[0].areaSqFt).toBeGreaterThan(90);
      expect(materialTakeoff(review.previewPlan!).flooring[0].finish).toBe('lvp');
      expect(renderPlanSvg(review.previewPlan!)).toContain(floorLook(review.previewPlan!, { finish: 'lvp' })!.material.baseColor);
      expect(plan.settings.defaultFloorFinish).toBe('none');
    }
  });
  it('changes box yaw via move and metadata edits', () => {
    const plan=applyProposal(createEmptyPlan(),proposal({kind:'placeFixture',fixture}));
    const moved=applyProposal(plan,proposal({kind:'patchFixture',id:'desk',patch:{yaw:Math.PI/2}}));
    expect(moved.fixtures[0]).toMatchObject({yaw:Math.PI/2});
    expect(applyProposal(moved,proposal({kind:'patchFixture',id:'desk',patch:{yaw:Math.PI}})).fixtures[0]).toMatchObject({yaw:Math.PI});
  });
});
