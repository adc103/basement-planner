import { regionForFixture } from '../src/core/hidden-regions';
import { applyProposal } from '../src/core/proposal';
import { proposalProblems } from '../src/core/proposal-check';
import { expect, it, vi } from 'vitest';
import { evalBasement, evalViewer } from '../evals/basement';
import { normalizeAIConfig } from '../src/ai/config';
import { PlannerTurn } from '../src/ai/planner-tools';
import { aiService } from '../src/ai/service';
import type { AIDetectedObject } from '../src/core/aiContext';
import { createEmptyPlan, FixtureSchema } from '../src/core/plan';
import { findPlacements } from '../src/core/placements';
import { ProposalReview } from '../src/core/proposal';

const item = { width: 24, depth: 24, height: 30 };

it('finds distinct positions and reproduces their fits at the returned orientations', () => {
  const { plan, ids } = evalBasement();
  const query = { item: { width: 72, depth: 34, height: 30 }, roomId: ids.family, near: { x: 150, y: 35 } };
  const result = findPlacements(plan, [], query);
  expect(result.fitting.length).toBeGreaterThan(1);
  expect(result.rejected.some(p => p.blockedBy.length)).toBe(true);
  for (const { x, y, yaw } of result.fitting) {
    expect(findPlacements(plan, [], { ...query, at: { x, y }, yaw }).fitting).toHaveLength(1);
  }
  expect(findPlacements(plan, [], query)).toEqual(result);
});

it('turns a long item to fit a narrow room and reports when neither orientation fits', () => {
  const { plan, ids } = evalBasement();
  const query = { roomId: ids.office, near: { x: 36, y: 48 }, clearanceIn: 0,
    item: { width: 72, depth: 24, height: 30 } };
  const result = findPlacements(plan, [], query);
  expect(result.fitting.length).toBeGreaterThan(0);
  expect(result.fitting.every(p => Math.abs(Math.sin(p.yaw)) > .99)).toBe(true);
  expect(findPlacements(plan, [], { ...query, yaw: 0 }).fitting).toHaveLength(0);
  const here = findPlacements(plan, [], { ...query, at: query.near });
  expect(here.fitting).toHaveLength(1);
  expect(here.rejected).toHaveLength(1);
  expect(findPlacements(plan, [], { ...query, item: { ...query.item, depth: 80 } }).fitting).toHaveLength(0);
});

it('distinguishes door swings, furniture collisions, and a narrow aisle with a measured blocker', () => {
  const { plan, ids } = evalBasement();
  const at = (x: number, y: number, extra = {}) =>
    findPlacements(plan, [], { item, at: { x, y }, yaw: 0, ...extra });
  expect(at(150, 18).rejected[0]?.blockedBy).toContainEqual(
    expect.objectContaining({ reason: 'doorSwing', blocker: expect.objectContaining({ id: ids.door }) }));
  expect(at(130, 84).rejected[0]?.blockedBy).toContainEqual(
    expect.objectContaining({ reason: 'collision', blocker: expect.objectContaining({ id: ids.couch }) }));
  expect(at(204, 125, { clearanceSide: 'right' }).rejected[0]?.blockedBy).toContainEqual(
    expect.objectContaining({ reason: 'walkingClearance', side: 'right', inches: 21,
      blocker: expect.objectContaining({ id: ids.east }) }));
  expect(at(204, 84).fitting).toHaveLength(1);
  expect(at(230, 84).rejected[0]?.blockedBy).toContainEqual(expect.objectContaining({ reason: 'roomBoundary' }));
});

it('tries facing the opposite way when clearance is required in front', () => {
  const { plan, ids } = evalBasement();
  const query = { item, at: { x: 204, y: 125 }, roomId: ids.family, clearanceSide: 'front' as const };
  const result = findPlacements(plan, [], query);
  expect(result.positionsChecked).toBe(4);
  expect(result.fitting.some(option => Math.cos(option.yaw) > .99)).toBe(true);
  expect(result.rejected.some(option => Math.cos(option.yaw) < -.99)).toBe(true);
});

it('checks room memory and current scans without treating the moving item or another floor as a blocker', () => {
  const { plan, ids } = evalBasement();
  const cabinet = FixtureSchema.parse({ id: 'cabinet', kind: 'real', shape: 'box', category: 'cabinet',
    x: 205, y: 130, z: 0, ...item, attachment: { kind: 'floor' } });
  const withMemory = { ...plan, roomMemory: { objects: [cabinet], walls: [] } };
  const at = { x: 205, y: 130 }, query = { at, item, clearanceIn: 0 };
  expect(findPlacements(withMemory, [], query).rejected[0]?.blockedBy[0]?.blocker.id).toBe('cabinet');
  expect(findPlacements(withMemory, [], { ...query, item: { fixtureId: 'cabinet' } }).fitting).toHaveLength(1);
  const live: AIDetectedObject = { id: 'scan', label: 'Bench', center: [205, 130, 15], size: [24, 24, 30] };
  expect(findPlacements(plan, [live], query).rejected[0]?.blockedBy[0]?.blocker.id).toBe('scan');
  expect(findPlacements(plan, [{ ...live, sameFloorAsViewer: false }], query).fitting).toHaveLength(1);
  expect(findPlacements(plan, [], { item: { fixtureId: ids.couch }, at: { x: 130, y: 84 }, yaw: -Math.PI / 2, clearanceIn: 0 }).fitting).toHaveLength(1);
  expect(() => findPlacements(createEmptyPlan(), [], { item })).toThrow(/outline the room/);
});

it('answers a marked-spot request through the AI tool and shows the blocked swing in the existing guide', async () => {
  const { plan, ids } = evalBasement();
  const review = new ProposalReview();
  const marks = [{ kind: 'point' as const, id: 'spot', surface: 'floor' as const, x: 150, y: 18, z: 0 }];
  const viewer = evalViewer();
  const turn = new PlannerTurn({ plan, marks, viewer }, review, null);
  const config = normalizeAIConfig({ provider: 'custom', model: 'fake', baseUrl: 'https://placement.invalid/v1', apiKey: 'test-key-1234' });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ choices: [{ message: {
    content: null, tool_calls: [{ id: 'placement', type: 'function', function: { name: 'findPlacements',
      arguments: JSON.stringify({ item, at: { kind: 'mark', id: 'spot' }, yaw: 0 }) } }],
  } }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: {
    content: JSON.stringify({ reply: 'The entry door swing blocks this spot.' }),
  } }] }));
  const result = await aiService.ask({ config, plan, marks, viewer, selection: null, prompt: 'Can I place this here?', tools: turn },
    { fetch });
  expect(result.reply).toMatch(/door swing/);
  expect(result.focus).toContainEqual(expect.objectContaining({ id: ids.door, kind: 'door', guide: 'swing' }));
  expect(result.proposal).toBeUndefined();
  expect(review.activeProposal).toBeNull();
  const request = JSON.parse(String(fetch.mock.calls[1]?.[1]?.body));
  expect(request.messages.find((m: {role:string}) => m.role === 'tool')?.content).toContain('doorSwing');
});

it('uses the same remembered and hidden obstacles in a placement search and proposal review', () => {
  const {plan} = evalBasement();
  const fixture = FixtureSchema.parse({id:'bench',kind:'real',shape:'box',category:'bench',
    x:204,y:125,z:0,...item,attachment:{kind:'floor'}});
  const query = {item,at:{x:fixture.x,y:fixture.y},clearanceIn:0};
  const edit = {summary:'Place a box',changes:[{kind:'placeFixture',fixture:{...fixture,id:'candidate',kind:'new'}}]};
  const remembered = {...plan,roomMemory:{objects:[fixture],walls:[]}};
  expect(findPlacements(remembered,[],query).fitting).toHaveLength(0);
  expect(proposalProblems(remembered,applyProposal(remembered,edit))).toEqual([
    {fixtureId:'candidate',text:'The bench overlaps the bench.'},
  ]);
  const modeled = {...plan,fixtures:[...plan.fixtures,fixture]};
  const hidden = {...modeled,hiddenRegions:[regionForFixture(modeled,fixture)!]};
  expect(findPlacements(hidden,[],query).fitting).toHaveLength(1);
  expect(proposalProblems(hidden,applyProposal(hidden,edit))).toEqual([]);
});
