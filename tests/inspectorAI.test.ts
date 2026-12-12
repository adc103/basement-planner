import {describe,expect,it} from 'vitest';
import {inspectorAIChips} from '../src/core/inspectorAI';
describe('contextual Inspector AI chips',()=>{
  it('offers exactly the targeted actions for supported selections',()=>{
    expect(inspectorAIChips('wall').map(c=>c.label)).toEqual(['Paint colors','Restyle']);
    expect(inspectorAIChips('fixture').map(c=>c.label)).toEqual(['Replace','Restyle']);
    expect(inspectorAIChips('room').map(c=>c.label)).toEqual(['Floor finishes','Furnish']);
    expect(inspectorAIChips('door')).toEqual([]);
    for(const kind of ['wall','fixture','room'])for(const chip of inspectorAIChips(kind)){
      expect(chip.prompt).toContain('selected '+kind);
      expect(chip.prompt).toMatch(/anchor/);
    }
  });
});
