import { WorkspaceAttachments } from '../src/ui/workspace-attachments';
import { ThoughtBuffer } from '../src/ai/client';
import { describe, expect, it, vi } from 'vitest';
import { CanvasTexture, Euler, Group, Vector3, UIKit, type UIKitMLAsset, type Entity } from '@iwsdk/core';
import { createPlanSession } from '../src/app/planSession';
import { VARIANTS_KEY } from '../src/core/persistence';
import { CameraViewfinder, viewfinderSize } from '../src/ui/camera-viewfinder';
import { HeadGazeSurfaces } from '../src/capture/head-gaze';
import { roomState } from '../src/app/plan-space';
import { spaceSetupView } from '../src/plan/space-setup';
import { WorkspaceRequest } from '../src/ui/workspace-request';
import { WorkspaceChat } from '../src/ui/workspace-chat';
import { SpatialMarkSchema, pointMarkFromHit, smoothMarkPath, type MarkPoint } from '../src/core/marks';
import { addOpening, addWallBetween, upsertRoom } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { ProposalReview } from '../src/core/proposal';
import { PlanStore } from '../src/core/store';
import { pickRecordedMarkSurface } from '../src/core/pick';
import { IDENTITY, worldToPlan } from '../src/core/alignment';
import { INCH_M } from '../src/core/units';
import { RibbonStroke } from '../src/ui/ribbon-stroke';
import { markStrokePositions } from '../src/ui/mark-stroke';
import { floorLayerVisible } from '../src/plan/plan-view';
import { readLayoutVariants, parkActiveVariant } from '../src/page/companion';
import { materialTakeoff } from '../src/core/takeoff';

function sample() {
  const store = new PlanStore(createEmptyPlan());
  let wall = '';
  let room = '';
  store.edit('Draw room', (plan) => {
    const corners = [{ x: 0, y: 0 }, { x: 144, y: 0 }, { x: 144, y: 120 }, { x: 0, y: 120 }];
    corners.forEach((point, i) => {
      const id = addWallBetween(plan, point, corners[(i + 1) % corners.length]!, { height: 96, thickness: 4.5, kind: 'new' })!;
      if (i === 0) wall = id;
    });
    room = upsertRoom(plan, { x: 50, y: 50 }, { name: 'Office' });
  });
  return { store, wall, room };
}

describe('AI proposal review', () => {
  it('derives the preview without editing the base, then applies and undoes it in one step', () => {
    const { store, wall, room } = sample();
    const review = new ProposalReview();
    const base = store.plan;
    review.propose(base, {
      summary: 'Finish the office',
      changes: [{ kind:'patchRoom',id:room,patch:{finish:'lvp'}}, { kind:'patchWall',id:wall,patch:{height:90}}],
    });
    expect(review.effectivePlan(base).walls[0]!.height).toBe(90);
    expect(review.effectivePlan(base).rooms[0]!.finish).toBe('lvp');
    expect(store.plan).toBe(base);
    review.previewCompareMode = 'before';
    expect(review.effectivePlan(base)).toBe(base);
    expect(review.apply(store)).toBe(true);
    expect(store.plan.rooms[0]!.finish).toBe('lvp');
    expect(store.undo()).toBe('Apply design proposal');
    expect(store.plan).toEqual(base);
  });

  it('only reveals a hidden floor layer in After when the proposal belongs to the current plan', () => {
    const { store, room } = sample();
    const review = new ProposalReview();
    const base = store.plan;
    review.propose(base, { summary: 'Tile', changes: [{ kind:'patchRoom',id:room,patch:{finish:'tile'}}] });
    expect(floorLayerVisible(false, review, base)).toBe(true);
    expect(review.effectivePlan(base).rooms[0]!.finish).toBe('tile');
    review.previewCompareMode = 'before';
    expect(floorLayerVisible(false, review, base)).toBe(false);
    expect(floorLayerVisible(true, review, base)).toBe(true);
    expect(review.effectivePlan(base)).toBe(base);
    review.previewCompareMode = 'after';
    store.edit('Rename', (plan) => { plan.name = 'New revision'; });
    expect(floorLayerVisible(false, review, store.plan)).toBe(false);
  });

  it('rejects proposals with invalid dimensions or targets and refuses stale apply', () => {
    const { store, wall } = sample();
    const review = new ProposalReview();
    store.edit('Door', (plan) => { addOpening(plan, { wallId: wall, type: 'door', offset: 60, width: 32, height: 80 }); });
    expect(() => review.propose(store.plan, { summary: 'Bad fit', changes: [{ kind:'patchWall',id:wall,patch:{height:70}}] })).toThrow(/taller than/);
    expect(() => review.propose(store.plan, { summary: 'Missing target', changes: [{ kind:'patchRoom',id:'missing',patch:{finish:'tile'}}] })).toThrow(/no longer/);
    review.propose(store.plan, { summary: 'Lower wall', changes: [{ kind:'patchWall',id:wall,patch:{height:90}}] });
    store.edit('Rename', (plan) => { plan.name = 'Updated'; });
    expect(review.apply(store)).toBe(false);
    expect(store.plan.walls[0]!.height).toBe(96);
    expect(review.activeProposal).toBeNull();
  });

  it('discards the preview without creating history', () => {
    const { store, room } = sample();
    const review = new ProposalReview();
    review.propose(store.plan, { summary: 'Tile', changes: [{ kind:'patchRoom',id:room,patch:{finish:'tile'}}] });
    review.discard();
    expect(review.effectivePlan(store.plan)).toBe(store.plan);
    expect(store.undoLabel).toBe('Draw room');
  });
});

describe('spatial marks and takeoff', () => {
  it('rounds open trace corners without moving its ends or changing the saved points', () => {
    const path: MarkPoint[] = [[0, 0, 0], [12, 0, 0], [12, 4, 0]];
    expect(smoothMarkPath(path, false)).toEqual([[0, 0, 0], [2, 0, 0], [10, 0, 0], [12, 1, 0], [12, 3, 0], [12, 4, 0]]);
    expect(smoothMarkPath(path, true)).toHaveLength(6);
    expect(path).toEqual([[0, 0, 0], [12, 0, 0], [12, 4, 0]]);
  });

  it('draws a surface-aligned stroke with world-space thickness and round endpoints', () => {
    const positions = markStrokePositions([], [[0, 0, 0], [12, 0, 0]], [0, 0, 1]);
    const points = Array.from({ length: positions.length / 3 }, (_, i) => positions.slice(i * 3, i * 3 + 3));
    expect(points.length).toBeGreaterThan(6);
    expect(points.every((point) => Math.abs(point[1]! - 0.014) < 1e-6)).toBe(true);
    expect(Math.max(...points.map((p) => p[2]!)) - Math.min(...points.map((p) => p[2]!))).toBeCloseTo(0.024);
    expect(Math.min(...points.map((p) => p[0]!))).toBeCloseTo(-0.012);
    expect(Math.max(...points.map((p) => p[0]!))).toBeCloseTo(12 * INCH_M + 0.012);
  });

  it('validates world-independent wall marks with a normal and three coordinates per point', () => {
    const area = { id: 'a', surface: 'wall', kind: 'area', normal: [1, 0, 0], points: [[0, 0, 0], [0, 10, 0], [0, 10, 10]] };
    expect(SpatialMarkSchema.parse(area)).toEqual(area);
    expect(SpatialMarkSchema.safeParse({ ...area, points: [[0, 0], [0, 1]] }).success).toBe(false);
  });

  it('rotates hit normals through the same inverse as worldToPlan, without translation or scaling', () => {
    const transform = { theta: Math.PI / 3, tx: 4.5, tz: -2.1 };
    const hit = { x: 2.4, y: 1.8, z: -3.6 };
    const normal = { x: 0.8, y: 0.36, z: 0.48 };
    const mark = pointMarkFromHit('wall-hit', transform, hit, normal);
    const start = worldToPlan(transform, hit);
    const end = worldToPlan(transform, { x: hit.x + normal.x, z: hit.z + normal.z });
    expect(mark).toMatchObject({ surface: 'wall', x: start.x, y: start.y, z: hit.y / INCH_M });
    expect(mark.normal![0]).toBeCloseTo((end.x - start.x) * INCH_M);
    expect(mark.normal![1]).toBeCloseTo((end.y - start.y) * INCH_M);
    expect(mark.normal![2]).toBeCloseTo(normal.y);
    expect(Math.hypot(...mark.normal!)).toBeCloseTo(1);
  });

  it('accounts for openings and buys 10% extra floor material', () => {
    const { store, wall } = sample();
    const before = materialTakeoff(store.plan);
    store.edit('Door and finish', (plan) => {
      addOpening(plan, { wallId: wall, type: 'door', offset: 60, width: 36, height: 80 });
      plan.rooms[0]!.finish = 'lvp';
    });
    const after = materialTakeoff(store.plan);
    expect(before.drywallSqFt - after.drywallSqFt).toBeCloseTo(40);
    expect(after.studs).toBeGreaterThan(0);
    expect(after.plateFeet).toBeGreaterThan(0);
    expect(after.flooring[0]!.buySqFt).toBe(Math.ceil(after.flooring[0]!.areaSqFt * 1.1));
  });
});

describe('layout variants', () => {
  it('ignores the old active snapshot and parks the live plan after a reload or import', () => {
    const old = createEmptyPlan();
    const inactive = { ...old, name: 'Gym' };
    const imported = { ...old, name: 'Imported office' };
    const state = readLayoutVariants(JSON.stringify({
      active: 'office',
      list: [{ id: 'office', name: 'Office', plan: old }, { id: 'gym', name: 'Gym', plan: inactive }],
    }));
    expect(state.list[0]!.plan).toBeNull();
    expect(state.list[1]!.plan).toEqual(inactive);
    expect(parkActiveVariant(state, imported)[0]!.plan).toBe(imported);
  });
});

describe('saving a proposal as a layout variant', () => {
  it('parks the After snapshot, retains the active plan and undo stack, and observes storage limits', () => {
    const values = new Map<string, string>();
    const session = createPlanSession({ storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    } });
    const base = session.store.plan;
    session.review.propose(base, { summary: 'Add a short wall', changes: [{ kind: 'addWall', a: { x: 0, y: 0 }, b: { x: 60, y: 0 } }] });
    session.review.previewCompareMode = 'before';
    const next = session.review.previewPlan!;
    let count = 0;
    session.onVariantsChange((state) => { count = state.list.length; });
    const name = 'Long workshop design '.repeat(3) + '🙂';
    const saved = session.savePlanAsVariant(next, name);
    expect(saved.name.length).toBeLessThanOrEqual(40);
    expect(saved.name).toBe(saved.name.trim());
    expect(count).toBe(2);
    expect(session.readLayoutVariants().active).toBe('original');
    expect(session.readLayoutVariants().list[1]).toEqual(saved);
    expect(session.store.plan).toBe(base);
    expect(session.store.canUndo).toBe(false);
    const duplicate = session.savePlanAsVariant(next, name);
    expect(duplicate.name).not.toBe(saved.name);
    for (let i = 3; i < 20; i++) session.savePlanAsVariant(next, `Layout ${i}`);
    const original = values.get(VARIANTS_KEY);
    expect(() => session.savePlanAsVariant(next, 'Overflow')).toThrow(/20 saved variants/);
    expect(values.get(VARIANTS_KEY)).toBe(original);
    expect(count).toBe(20);
    session.dispose();
  });

  it('reports a storage failure without replacing the plan or its review', () => {
    const session = createPlanSession({ storage: { getItem: () => null, setItem: () => { throw new Error('quota'); } } });
    const base = session.store.plan;
    expect(() => session.savePlanAsVariant(base, 'Layout')).toThrow(/could not save/);
    expect(session.store.plan).toBe(base);
    expect(session.readLayoutVariants().list).toHaveLength(1);
    session.dispose();
  });
});

describe('marking without a physical hit-test', () => {
  it('uses recorded real walls or the aligned floor, not air or a wall opening', () => {
    const store = new PlanStore(createEmptyPlan());
    let wall = '';
    store.edit('Real wall', plan => { wall = addWallBetween(plan,{x:-50,y:-80},{x:50,y:-80},{kind:'existing',height:96,thickness:4})!; });
    const ray = {origin:{x:0,y:1,z:0},dir:{x:0,y:0,z:-1}};
    expect(pickRecordedMarkSurface(store.plan,IDENTITY,ray)).toMatchObject({distance:expect.closeTo(78*INCH_M),normal:{x:expect.closeTo(0),y:0,z:1}});
    store.edit('Door',plan=>{addOpening(plan,{wallId:wall,type:'door',offset:50,width:30,height:80});});
    expect(pickRecordedMarkSurface(store.plan,IDENTITY,ray)).toBeNull();
    expect(pickRecordedMarkSurface(store.plan,IDENTITY,{origin:{x:0,y:1,z:0},dir:{x:0,y:-1,z:0}})).toEqual({distance:1,normal:{x:0,y:1,z:0}});
    expect(pickRecordedMarkSurface(store.plan,IDENTITY,{origin:{x:0,y:1,z:0},dir:{x:0,y:1,z:0}})).toBeNull();
  });
});

describe('editing a previously sent request', () => {
  it('uses the explicit Edit control to copy a request without deleting the conversation', () => {
    const messages = new UIKit.Container();
    const empty = new UIKit.Container();
    const doc = { getElementById: (id: string) => id === 'ai-messages' ? messages : id === 'ai-empty' ? empty : undefined };
    const edit = vi.fn();
    const chat = new WorkspaceChat(doc as unknown as UIKitMLAsset, edit);
    const user = chat.append('user', 'Original “request”')!;
    chat.append('assistant', 'Answer');
    user.bubble.dispatchEvent({type:'click'} as never);
    expect(edit).not.toHaveBeenCalled();
    user.bubble.children[0]!.children.find(child => child.name === 'ai-edit-message-1')!.dispatchEvent({type:'click'} as never);
    expect(edit).toHaveBeenCalledWith('Original “request”');
    expect(messages.children).toHaveLength(2);
    chat.clear();messages.dispose();empty.dispose();
  });
});

describe('canceling a chat turn', () => {
  it('rolls back only the pending user message and can resend the same text', () => {
    const messages = new UIKit.Container();
    const empty = new UIKit.Container();
    const doc = { getElementById: (id: string) => id === 'ai-messages' ? messages : id === 'ai-empty' ? empty : undefined };
    const chat = new WorkspaceChat(doc as unknown as UIKitMLAsset);
    const first = chat.append('user', 'First question');
    chat.append('assistant', 'First answer');
    chat.popLastUser(first);
    expect(messages.children).toHaveLength(2);
    const diagnostic = chat.append('user', 'Move the fixture');
    expect(messages.children).toHaveLength(3);
    chat.popLastUser(diagnostic);
    expect(messages.children).toHaveLength(2);
    chat.append('user', 'Move the fixture');
    expect(messages.children).toHaveLength(3);
    chat.clear();
    expect(chat.hasMessages).toBe(false);
    messages.dispose();
    empty.dispose();
  });
});

describe('shared XR ribbons and inline assistant turn', () => {
  it('writes finite triangle geometry for open vertical 3D curves and closed surface strokes', () => {
    const ribbon = new RibbonStroke(4);
    const points = [new Vector3(), new Vector3(0, 1, 0), new Vector3(1, 1, 1)];
    for (const normal of [undefined, new Vector3(0, 1, 0)]) {
      ribbon.reset();
      ribbon.append(points, 0.006, !!normal, normal);
      ribbon.finish();
      expect(ribbon.geometry.drawRange.count).toBeGreaterThan(12);
      expect(ribbon.copyPositions().every(Number.isFinite)).toBe(true);
      expect(ribbon.copyPositions().length).toBe(ribbon.geometry.drawRange.count * 3);
    }
    ribbon.dispose();
  });

  it('keeps completed sub-second reasoning readable as one second', () => {
    const messages = new UIKit.Container();
    const doc = { getElementById: (id: string) => id === 'ai-messages' ? messages : undefined };
    const chat = new WorkspaceChat(doc as unknown as UIKitMLAsset);
    chat.beginAssistantTurn();
    chat.updateThought('Thinking...', 0, 'Checking fit');
    const bubble = messages.children[0] as UIKit.Container;
    const section = bubble.children[1] as UIKit.Container;
    const pill = section.children[0] as UIKit.Container;
    const label = pill.children[0] as UIKit.Text;
    chat.finishAssistantTurn('Ready', 0.2);
    expect(label.properties.peek().text).toBe('Thought for 1s (1 step)');
    expect(pill.properties.peek().minHeight).toBe(30);
    expect(pill.properties.peek().pointerEvents).toBe('auto');
    chat.clear();
    messages.dispose();
  });

  it('collapses the live assistant thought inside the reply, toggles it and rolls back pending turns', () => {
    const messages = new UIKit.Container();
    const doc = { getElementById: (id: string) => id === 'ai-messages' ? messages : undefined };
    const chat = new WorkspaceChat(doc as unknown as UIKitMLAsset);
    const user = chat.append('user', 'Put a table nearby');
    chat.beginAssistantTurn();
    chat.updateThought('Thinking...', 3, 'Checking fit');
    const bubble = messages.children[1] as UIKit.Container;
    const section = bubble.children[1] as UIKit.Container;
    const pill = section.children[0] as UIKit.Container;
    const label = pill.children[0] as UIKit.Text;
    const body = section.children[2] as UIKit.Text;
    expect(label.properties.peek().text).toContain('Checking fit 3s');
    expect(body.properties.peek().text).toBe('Checking fit');
    const dot=pill.children[1] as UIKit.Container;
    chat.update(350);const bright=dot.properties.peek().opacity;
    chat.update(1050);expect(dot.properties.peek().opacity).toBeLessThan(Number(bright));
    expect(section.properties.peek().backgroundColor).toBe('#232a33');
    chat.finishAssistantTurn('Table preview', 4);
    expect(label.properties.peek().text).toContain('Thought for 4s');
    expect(body.properties.peek().display).toBe('none');
    expect(dot.properties.peek().display).toBe('none');
    pill.dispatchEvent({type:'click'} as never);
    expect((section.children[1] as UIKit.Container).properties.peek().display).toBe('flex');
    expect(bubble.children).toHaveLength(3);
    const pending = chat.append('user', 'Move it');
    chat.beginAssistantTurn();
    chat.popPendingTurn(pending);
    expect(messages.children).toHaveLength(2);
    chat.popPendingTurn(user);
    expect(messages.children).toHaveLength(2);
    chat.clear();
    messages.dispose();
  });
});

describe('camera viewfinder and environment grounding', () => {
  it('anchors a compact zero-roll monitor to the right grip with a head fallback', () => {
    const frame = new CameraViewfinder();
    const head = new Group();
    head.position.set(1, 1.6, 2);
    head.rotation.set(.12,Math.PI/2,.25,'YXZ');
    const grip=new Group();grip.position.set(1.25,1.05,1.4);
    const geo = frame.mesh.geometry;
    geo.computeBoundingBox();
    const size=geo.boundingBox!.getSize(new Vector3());
    expect(size.x).toBeCloseTo(.24);
    expect(size.y).toBeCloseTo(.135);
    expect(viewfinderSize(168,104).width/viewfinderSize(168,104).height).toBeCloseTo(168/104);
    frame.update(head, true, false,grip);
    expect(frame.mesh.position.toArray()).toEqual([expect.closeTo(1.25),expect.closeTo(1.15),expect.closeTo(1.4)]);
    expect(new Euler().setFromQuaternion(frame.mesh.quaternion,'YXZ').z).toBeCloseTo(0);
    grip.position.x+=.04;
    frame.update(head,true,false,grip,1/72);
    expect(frame.mesh.position.x).toBeGreaterThan(1.25);
    expect(frame.mesh.position.x).toBeLessThan(1.29);
    frame.update(head,true,false);
    expect(frame.mesh.position.toArray()).toEqual([expect.closeTo(.45),expect.closeTo(1.33),expect.closeTo(1.77)]);
    expect(new Euler().setFromQuaternion(frame.mesh.quaternion,'YXZ').z).toBeCloseTo(0);
    expect(frame.mesh.material.depthTest).toBe(false);
    expect(frame.mesh.frustumCulled).toBe(false);
    frame.update(head,true,true);
    expect(frame.mesh.geometry).toBe(geo);
    expect(frame.mesh.material.color.getHex()).toBe(0xffffff);
    frame.update(head,false,false);
    expect(frame.mesh.visible).toBe(false);
    frame.dispose();
  });
  it('intersects bounded XR plane polygons along head gaze rather than the hand ray', () => {
    const object3D = new Group();
    object3D.position.set(0,.8,-1);
    const polygon = [{x:-.5,y:0,z:-.5},{x:.5,y:0,z:-.5},{x:.5,y:0,z:.5},{x:-.5,y:0,z:.5}];
    const plane = { object3D, getValue:()=>({polygon}) } as unknown as Entity;
    const probe = new HeadGazeSurfaces();
    const origin = new Vector3(0,1.6,0);
    const dir = new Vector3(0,-.8,-1).normalize();
    const hit = probe.hit([plane],origin,dir,IDENTITY);
    expect(hit).toMatchObject({kind:'surface',point:[expect.closeTo(0),expect.closeTo(-1/INCH_M),expect.closeTo(.8/INCH_M)],
      distanceIn:expect.closeTo(Math.hypot(.8,1)/INCH_M)});
    expect(probe.hit([plane],origin,new Vector3(1,-.8,-1).normalize(),IDENTITY)).toBeNull();
    const ready = roomState.ready, hidden = spaceSetupView.hidden;
    try {
      roomState.ready = false;
      expect(probe.hit([plane], origin, dir, IDENTITY)).toBeNull();
      roomState.ready = true;
      spaceSetupView.hidden = true; // simulates no room scan, not a hidden drawing layer
      expect(probe.hit([plane], origin, dir, IDENTITY)).toBeNull();
      spaceSetupView.hidden = false;
      expect(probe.hit([plane], origin, dir, IDENTITY)).toEqual(hit);
    } finally {
      roomState.ready = ready;
      spaceSetupView.hidden = hidden;
    }
  });
});

import { clampFloorMark } from '../src/core/pick';
it.each(['existing','new'] as const)('clamps repeated floor stroke samples at the nearest %s wall',kind=>{
  const store=new PlanStore(createEmptyPlan());
  store.edit('Wall',p=>addWallBetween(p,{x:0,y:-50},{x:0,y:50},{kind,height:96,thickness:4}));
  const from={x:-20,y:0},to={x:20,y:0};
  const clipped=clampFloorMark(store.plan,from,to);
  expect(clipped.x).toBeCloseTo(-2.15);expect(clipped.y).toBe(0);
  expect(clampFloorMark(store.plan,clipped,to).x).toBeCloseTo(clipped.x);
  expect(pickRecordedMarkSurface(store.plan,IDENTITY,{origin:{x:-.5,y:1,z:0},dir:{x:.6,y:-.8,z:0}})?.normal.y).toBe(0);
});

it('buffers whole-word reasoning previews and shows full wrapped text when expanded',()=>{
  const messages=new UIKit.Container();
  const chat=new WorkspaceChat({getElementById:(id:string)=>id==='ai-messages'?messages:undefined} as unknown as UIKitMLAsset);
  chat.beginAssistantTurn();
  const buffer=new ThoughtBuffer((full,preview)=>chat.updateThought('Thinking...',3,full,preview));
  const section=(messages.children[0] as UIKit.Container).children[1] as UIKit.Container;
  const pill=section.children[0] as UIKit.Container, body=section.children[2] as UIKit.Text;
  buffer.push('Checking clear',0);
  expect(body.properties.peek().text).toBe('Checking');
  buffer.push('ance and ',100);
  expect(body.properties.peek().text).toBe('Checking');
  buffer.push('dimensions.',200);
  expect(body.properties.peek().text).toBe('Checking clearance and dimensions.');
  buffer.push(' Next incom',300);
  expect(body.properties.peek().text).toBe('Checking clearance and dimensions.');
  buffer.push('plete step.\n# Finish\n',500);
  expect(body.properties.peek().text).toBe('Finish');
  const tail='Long reasoning '+ 'with readable detail '.repeat(40);
  buffer.push(tail,1200);buffer.finish();
  chat.finishAssistantTurn('Ready',5);
  expect(body.properties.peek().display).toBe('none');
  pill.dispatchEvent({type:'click'} as never);
  expect((section.children[1] as UIKit.Container).properties.peek().display).toBe('flex');
  const rows=(section.children[1] as UIKit.Container).children as UIKit.Container[];
  const full=rows.map(row=>(row.children[1] as UIKit.Text).properties.peek().text).join('\n');
  expect(full).toContain('Checking clearance and dimensions.');
  expect(full).toContain(tail.trim());
  const last=rows.at(-1)!;(last.children[0] as UIKit.Container).dispatchEvent({type:'click'} as never);
  expect((last.children[1] as UIKit.Text).properties.peek().display).toBe('flex');
  chat.clear();messages.dispose();
});

it('keeps photo count badges on their own sent messages only and rolls back a failed turn',()=>{
  const messages=new UIKit.Container();
  const chat=new WorkspaceChat({getElementById:(id:string)=>id==='ai-messages'?messages:undefined} as unknown as UIKitMLAsset);
  const one=chat.append('user','One',1)!;
  chat.append('assistant','Reply');
  const two=chat.append('user','Two',2)!;
  chat.beginAssistantTurn();
  expect((one.bubble.children.at(-1) as UIKit.Text).properties.peek().text).toBe('1 photo');
  expect((two.bubble.children.at(-1) as UIKit.Text).properties.peek().text).toBe('2 photos');
  chat.popPendingTurn(two);
  expect(messages.children).toHaveLength(2);
  expect((one.bubble.children.at(-1) as UIKit.Text).properties.peek().text).toBe('1 photo');
  chat.clear();messages.dispose();
});

it('retains pipeline and reasoning steps and toggles their details individually',()=>{
 const messages=new UIKit.Container(),doc={getElementById:(id:string)=>id==='ai-messages'?messages:undefined};
 const chat=new WorkspaceChat(doc as unknown as UIKitMLAsset);
 chat.beginAssistantTurn();chat.updateThought('Preparing context',0);chat.updateThought('Thinking...',1,'**Checking dimensions**\nMeasure the wall.\n\n## Drafting layout\nPlace the chair.');chat.updateThought('Checking clearances',3);chat.finishAssistantTurn('Ready',4);
 const bubble=messages.children[0] as UIKit.Container,section=bubble.children[1] as UIKit.Container,pill=section.children[0] as UIKit.Container,timeline=section.children[1] as UIKit.Container;
 expect((pill.children[0] as UIKit.Text).properties.peek().text).toBe('Thought for 4s (4 steps)');
 const toggle = pill.children[2] as UIKit.Text;
 expect(toggle.properties.peek().text).toBe('Show');
 pill.dispatchEvent({type:'click'} as never);expect(timeline.properties.peek().display).toBe('flex');
 expect(toggle.properties.peek().text).toBe('Hide');
 const row=timeline.children[1] as UIKit.Container,header=row.children[0] as UIKit.Container,detail=row.children[1] as UIKit.Text;
 expect(detail.properties.peek().text).toContain('Measure the wall.');expect(detail.properties.peek().display).toBe('none');
 header.dispatchEvent({type:'click'} as never);expect(detail.properties.peek().display).toBe('flex');
 header.dispatchEvent({type:'click'} as never);expect(detail.properties.peek().display).toBe('none');
 chat.clear();messages.dispose();
});

it('keeps a detached proposal snapshot on the completed assistant card',()=>{
 const messages=new UIKit.Container(),doc={getElementById:(id:string)=>id==='ai-messages'?messages:undefined};
 const initial={summary:'Floor layout',changes:[{kind:'patchSettings' as const,patch:{defaultFloorFinish:'lvp' as const,applyToRooms:true}}]};
 const reloaded=structuredClone(initial);const preview=vi.fn(()=>reloaded);
 const chat=new WorkspaceChat(doc as unknown as UIKitMLAsset,undefined,{replay:vi.fn(),revise:vi.fn(),preview,copy:vi.fn()});
 chat.beginAssistantTurn();chat.updateThought('Checking clearances',1);chat.finishAssistantTurn('Floor plan ready',2,initial);
 const card=(messages.children[0] as UIKit.Container).children.at(-1) as UIKit.Container;
 const status=card.children[1] as UIKit.Text,buttons=card.children[3] as UIKit.Container;
 chat.syncArtifacts(initial, null);
 expect(status.properties.peek().text).toBe('Active preview');
 expect(buttons.properties.peek().display).toBe('none');
 expect(card.children).toHaveLength(4);
 expect(buttons.children.map(button => button.name)).toEqual([expect.stringMatching(/^ai-artifact-preview-/)]);
 chat.syncArtifacts(null, null);expect(status.properties.peek().text).toBe('Saved in chat');expect(buttons.properties.peek().display).toBe('flex');
 initial.summary='Edited elsewhere';(buttons.children[0] as UIKit.Container).dispatchEvent({type:'click'} as never);
 expect(preview).toHaveBeenCalledWith(expect.objectContaining({summary:'Floor layout'}));
 chat.syncArtifacts(reloaded, null);expect(status.properties.peek().text).toBe('Active preview');expect(buttons.properties.peek().display).toBe('none');
 chat.syncArtifacts(null,reloaded);expect(status.properties.peek().text).toBe('Applied');
 chat.clear();messages.dispose();
});

import { WorkspaceSystem } from '../src/workspace';

it('moves attachments out of the composer on send, restores them on Stop, and disposes once on completion',()=>{
  const slots=new Map<string,Group&{setProperties:ReturnType<typeof vi.fn>}>();
  const doc={getElementById(id:string){let el=slots.get(id);if(!el){el=Object.assign(new Group(),{setProperties:vi.fn()});slots.set(id,el);}return el;}};
  const image=Object.assign(new Group(),{dispose:vi.fn()}),texture=new CanvasTexture({} as HTMLCanvasElement);
  const dispose=vi.spyOn(texture,'dispose'),photo={image,texture,blob:new Blob(['image']),context:undefined};
  const file={kind:'text',name:'takeoff.csv',size:12,text:'Wall,Length'};
  const attachments=new WorkspaceAttachments();attachments.photos.push(photo as never);attachments.files.push(file as never);
  const system=Object.assign(Object.create(WorkspaceSystem.prototype),{doc,attachments,photoCamera:{busy:false},voice:{busy:false,transcribing:false,playback:{stop:vi.fn(),active:false}},request:new WorkspaceRequest(),pendingDraft:null,transcript:'Hold',retryDraft:null,refreshChatControls:vi.fn()});
  system.paintPhotos();expect(image.parent).toBe(slots.get('ai-photo-thumb-0'));
  const pending=system.takePendingDraft('Hold');
  expect(pending.photos[0]).toBe(photo);expect(pending.files[0]).toBe(file);
  expect(attachments.photos).toHaveLength(0);expect(attachments.files).toHaveLength(0);expect(image.parent).toBeNull();
  expect(slots.get('ai-photos')?.setProperties).toHaveBeenLastCalledWith({display:'none'});
  expect(dispose).not.toHaveBeenCalled();
  system.transcript='';system.request.start({aiRequestPending:false},undefined);system.cancelAIRequest();
  expect(attachments.photos[0]).toBe(photo);expect(attachments.files[0]).toBe(file);expect(system.transcript).toBe('Hold');
  expect(image.parent).toBe(slots.get('ai-photo-thumb-0'));
  system.takePendingDraft('Hold');system.disposePendingDraft();system.disposePendingDraft();
  expect(dispose).toHaveBeenCalledOnce();expect(image.dispose).toHaveBeenCalledOnce();
});

it('adds Revise only to proposal replies', () => {
  const messages = new UIKit.Container();
  const doc = { getElementById: (id: string) => id === 'ai-messages' ? messages : undefined };
  const replay = vi.fn(), revise = vi.fn();
  const chat = new WorkspaceChat(doc as unknown as UIKitMLAsset, undefined,
    { replay, revise, preview: vi.fn(), copy: vi.fn() });
  try {
    chat.append('assistant', 'The wall is eight feet tall.');
    chat.beginAssistantTurn();
    chat.finishAssistantTurn('Use the side door.', 2);
    chat.beginAssistantTurn();
    chat.finishAssistantTurn('Floor plan ready', 2, { summary: 'Paint the floor', changes: [] });
    const names = (index: number) => {
      const actions: string[] = [];
      messages.children[index]!.traverse(node => {
        if (/^ai-(replay|revise)-/.test(node.name)) actions.push(node.name.split('-')[1]!);
      });
      return actions;
    };
    expect(names(0)).toEqual(['replay']);
    expect(names(1)).toEqual(['replay']);
    expect(names(2)).toEqual(['replay', 'revise']);
  } finally { chat.clear(); messages.dispose(); }
});

describe('in-flight AI proposal completion', () => {
  it.each([true, false])('keeps the answer and artifact after a concurrent edit (compatible: %s)', async compatible => {
    const { store, wall } = sample();
    const review = new ProposalReview();
    const messages = new UIKit.Container();
    const chat = new WorkspaceChat({getElementById:(id:string)=>id==='ai-messages'?messages:undefined} as unknown as UIKitMLAsset,
      undefined, {replay:vi.fn(), revise:vi.fn(), preview:vi.fn(), copy:vi.fn()});
    const say = vi.fn();
    const finish = vi.spyOn(chat, 'finishAssistantTurn');
    const system = Object.assign(Object.create(WorkspaceSystem.prototype), {
      chat, say, request:new WorkspaceRequest(), presence:{setFocus:vi.fn()},
    });
    const proposal = {summary:'Lower the wall',changes:[{kind:'patchWall' as const,id:wall,patch:{height:90}}]};
    const base = store.plan,requestState=review.requestState(store.plan);
    chat.append('user', 'Lower the wall');
    chat.beginAssistantTurn();
    const pending = Promise.resolve({reply:'Here is the wall update.',proposal});
    store.edit('Concurrent edit', draft => {
      draft.name = 'Edited while thinking';
      if (!compatible) draft.walls.find(item => item.id === wall)!.locked = true;
    });
    const latest = store.plan;
    expect(latest).not.toBe(base);
    try {
      const result = await pending;
      expect(() => system.finishAIReply({store,review}, result,requestState)).not.toThrow();
      expect(store.plan).toBe(latest);
      expect(finish).toHaveBeenCalledWith(result.reply, expect.any(Number), expect.objectContaining(proposal), expect.any(Object));
      expect(messages.children).toHaveLength(2);
      if (compatible) {
        expect(review.isCurrent(latest)).toBe(true);
        expect(review.previewPlan?.name).toBe('Edited while thinking');
        expect(review.previewPlan?.walls.find(item => item.id === wall)?.height).toBe(90);
        expect(say).toHaveBeenCalledWith('Review the proposed changes below');
      } else {
        expect(review.activeProposal).toBeNull();
        expect(review.previewPlan).toBeNull();
        expect(say).toHaveBeenCalledWith('The plan changed while AI was thinking; tap Preview in room or ask again.');
        chat.syncArtifacts(null, null);
        const card = messages.children[1]!.children.at(-1) as UIKit.Container;
        expect((card.children[1] as UIKit.Text).properties.peek().text).toBe('Saved in chat');
        expect((card.children[3] as UIKit.Container).properties.peek().display).toBe('flex');
      }
    } finally { chat.clear(); messages.dispose(); }
  });
});

it('shows only retained chips and the partial apply count on the assistant card',()=>{
  const messages=new UIKit.Container(),chat=new WorkspaceChat({getElementById:(id:string)=>id==='ai-messages'?messages:undefined} as unknown as UIKitMLAsset,undefined,{replay:vi.fn(),revise:vi.fn(),preview:vi.fn(),copy:vi.fn()});
  const review=new ProposalReview(),{store}=sample();
  review.propose(store.plan,{summary:'Floor and partition',changes:[
    {kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}},
    {kind:'addWall',a:{x:1000,y:1000},b:{x:1120,y:1000}}
  ]});
  const full=review.activeProposal!;
  try{
    chat.beginAssistantTurn();chat.finishAssistantTurn('Ready',1,full);
    chat.syncArtifacts(full,null);
    review.toggleChange(store.plan,1,false);review.apply(store);
    chat.syncArtifacts(null,review.lastAppliedProposal,review.lastAppliedSelection);
    const card=(messages.children[0] as UIKit.Container).children.at(-1) as UIKit.Container;
    expect((card.children[1] as UIKit.Text).properties.peek().text).toBe('Applied 1 of 2');
    const chips=card.children[2] as UIKit.Container;
    expect(chips.children.map(c=>(c as UIKit.Text).properties.peek().text)).toEqual(['Tile floor']);
  }finally{chat.clear();messages.dispose();}
});

it('keeps a manually edited preview and does not resolve or open a stale reply panel',()=>{
  const {store,wall}=sample(),review=new ProposalReview();
  review.propose(store.plan,{summary:'Current',changes:[{kind:'patchWall',id:wall,patch:{height:90}}]});
  const requestState=review.requestState(store.plan);
  expect(review.editPreview(store.plan,d=>{d.walls.find(w=>w.id===wall)!.height=88;})).toBe(true);
  const edited=review.previewPlan,owner=review.activeProposal;
  const say=vi.fn(),showSurface=vi.fn(),addSurfaceCard=vi.fn();
  const system=Object.assign(Object.create(WorkspaceSystem.prototype),{chat:{finishAssistantTurn:vi.fn(),addSurfaceCard},say,showSurface,request:new WorkspaceRequest(),presence:{setFocus:vi.fn()}});
  const proposal={summary:'Late',changes:[{kind:'patchWall',id:wall,patch:{height:80}}]};
  const surface={id:'late',title:'Late',anchor:{kind:'viewer'},blocks:[{kind:'checklist',items:[{label:'Wall',changeIndex:0,checked:true}]}]};
  system.finishAIReply({store,review},{reply:'Late response',proposal,surface},requestState);
  expect(review.previewPlan).toBe(edited);expect(review.activeProposal).toBe(owner);
  expect(showSurface).not.toHaveBeenCalled();expect(say).toHaveBeenCalledWith(expect.stringContaining('preview changed'));
  expect(addSurfaceCard).toHaveBeenCalledWith(surface,expect.any(Function));
  addSurfaceCard.mock.calls[0][1]();expect(showSurface).not.toHaveBeenCalled();
});

it('places the single workspace only once',()=>{
 const place=vi.fn(),system=Object.assign(Object.create(WorkspaceSystem.prototype),{placed:false,place});
 system.ensurePlacement();system.ensurePlacement();expect(place).toHaveBeenCalledOnce();
});
