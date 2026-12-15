import { expect, it, vi } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { defaultAIConfig, MODEL_PRESETS } from '../src/ai/config';
import { nextSettingsModel } from '../src/ui/settings-system';
import { aiService, rememberOlderTurn } from '../src/ai/service';
import { buildAIContext } from '../src/core/aiContext';
import { addCutout, addWallBetween } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { availableRoomName } from '../src/core/rooms';
import { PlanStore } from '../src/core/store';

function local() {
  const values = new Map<string,string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key,value); } };
}

it('uses the lowest available preset suffix and keeps the selected room name', () => {
  const rooms = [{id:'a',name:'Bedroom'},{id:'b',name:'Bedroom 3'},{id:'c',name:'BEDROOM 4'}];
  expect(availableRoomName(rooms, ' Bedroom ')).toBe('Bedroom 2');
  expect(availableRoomName(rooms, 'Bedroom', 'a')).toBe('Bedroom');
  expect(availableRoomName(rooms, 'The    reading room')).toBe('The reading room');
});

it('opens a saved layout, parks the previous plan and restores it after switching back', () => {
  const storage = local();
  const session = createPlanSession({storage});
  session.store.edit('Name original', d => { d.name = 'Original plan'; });
  const saved = session.savePlanAsVariant({...session.store.plan,name:'Alternative'},'Alternative');
  expect(session.openLayoutVariant(saved.id)).toBe('Alternative');
  expect(session.store.plan.name).toBe('Alternative');
  expect(session.readLayoutVariants().active).toBe(saved.id);
  expect(session.openLayoutVariant('original')).toBe('Original');
  expect(session.store.plan.name).toBe('Original plan');
  session.dispose();
});

it('preserves the current plan and undo history if the new layout cannot be saved', () => {
  const storage = local();
  const setItem = storage.setItem;
  const session = createPlanSession({storage});
  session.store.edit('Name original', d => { d.name = 'Original plan'; });
  session.flush();
  const current = session.store.plan;
  const saved = session.savePlanAsVariant({...current,name:'Alternative'},'Alternative');
  vi.spyOn(storage, 'setItem').mockImplementation((key,value) => {
    if (key === 'bp:plan:v2') throw new Error('quota');
    setItem(key,value);
  });
  const quiet = vi.spyOn(console,'warn').mockImplementation(() => {});
  try {
    expect(() => session.openLayoutVariant(saved.id)).toThrow('still open');
    expect(session.readLayoutVariants().active).toBe('original');
    expect(session.store.plan).toBe(current);
    expect(session.store.undoLabel).toBe('Name original');
  } finally { quiet.mockRestore(); session.dispose(); }
});

it('keeps a custom headset model in the provider-specific preset cycle', () => {
  const storage = local();
  const config = {...defaultAIConfig('openrouter'), model:'custom/preferred'};
  let model = nextSettingsModel(config, storage);
  expect(model).toBe(MODEL_PRESETS.openrouter[0]?.id);
  for (const _ of MODEL_PRESETS.openrouter) model = nextSettingsModel({...config,model:model!},storage);
  expect(model).toBe('custom/preferred');
});

it('serializes physical references and includes model code only when requested or selected', () => {
  const store = new PlanStore(createEmptyPlan());
  store.edit('Room geometry', d => {
    const wallId = addWallBetween(d,{x:0,y:0},{x:110,y:0},{kind:'existing',source:'scan',height:96,thickness:8})!;
    addWallBetween(d,{x:0,y:7},{x:110,y:7},{height:96,thickness:4});
    addCutout(d,wallId,[{u:4,v:4},{u:30,v:4},{u:12,v:24}]);
    d.measures.push({id:'tape',a:{x:0,y:0,z:0},b:{x:12,y:16,z:0},truth:20.1});
    d.models.script = {kind:'script',bounds:[10,10,10],code:'content to retain only if requested'};
  });
  const p = store.plan;
  const general = buildAIContext(p,[],null);
  expect(general.measures[0]).toMatchObject({id:'tape',distanceIn:20,measuredIn:20.1});
  expect(general.walls.some(wall => wall.concreteBacked)).toBe(true);
  expect(general.walls.some(wall => wall.source === 'scan')).toBe(true);
  expect(general.cutouts[0]?.points).toEqual([[4,4],[30,4],[12,24]]);
  expect(general.models.find(model => model.id === 'script')).not.toHaveProperty('code');
  expect(buildAIContext(p,[],null,null,[],false,new Set(['script'])).models.find(model => model.id === 'script')).toHaveProperty('code');
});

it('rolls up older chat and omits source from unchanged proposals and repair messages', async () => {
  const code = 'unique private model definition '.repeat(100);
  const proposal = {summary:'Furniture',changes:[{kind:'defineModel' as const,id:'oak',
    model:{kind:'script' as const,bounds:[10,10,10] as [number,number,number], code}}]};
  let olderHistory = '';
  for (let i = 0; i < 20; i++) olderHistory = rememberOlderTurn(olderHistory,{prompt:'Question number '+i,reply:'A concise answer '.repeat(10)});
  expect(olderHistory.length).toBeLessThanOrEqual(1600);
  expect(olderHistory).toContain('Question number 19');
  const invalid = {...proposal,changes:[...proposal.changes,{kind:'patchWall',id:'unknown',patch:{height:88}}]};
  const content = (value: unknown) => Response.json({choices:[{message:{content:JSON.stringify(value)}}]});
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(content({reply:'A draft',proposal:invalid})).mockResolvedValueOnce(content({reply:'Ready.'}));
  await aiService.ask({config:defaultAIConfig('custom'),plan:createEmptyPlan(),selection:null,marks:[],
    prompt:'What material is used?',activeProposal:proposal,olderHistory},{fetch});
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, request] of fetch.mock.calls) {
    expect(String(request?.body)).toContain('olderConversation');
    expect(String(request?.body)).not.toContain('unique private model definition');
  }
});
