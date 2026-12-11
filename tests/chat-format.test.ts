import { describe, expect, it } from 'vitest';
import { chatBlocks, headsetText, reasoningSteps } from '../src/ui/chat-format';

describe('headset chat formatting', () => {
  it('uses supported punctuation for model and keyboard text', () => {
    expect(headsetText('“Door”—it’s 32 in…')).toBe('"Door"-it\'s 32 in...');
  });

  it('keeps headings, paragraphs, and list items distinct', () => {
    expect(chatBlocks('# Room plan\n\nFirst line\ncontinues here.\n\n- **Door** is 32 in.\n2. Leave clearance.')).toEqual([
      { kind: 'heading', text: 'Room plan', level:1 },
      { kind: 'text', text: 'First line continues here.' },
      { kind: 'list', text: '- Door is 32 in.', marker:'-',runs:[{kind:'bold',text:'Door'},{kind:'plain',text:' is 32 in.'}] },
      { kind: 'list', text: '2. Leave clearance.', marker:'2.' },
    ]);
  });

  it('keeps code and literal tags as text and strips link markup', () => {
    expect(chatBlocks('[Wall note](https://example.invalid) <img>\n\n```text\n  keep **literal** text\n```')).toEqual([
      { kind: 'text', text: 'Wall note <img>' },
      { kind: 'code', text: '  keep **literal** text' },
    ]);
  });
});

it('parses tables, quotes and specs without raw markdown',()=>{
 const blocks=chatBlocks("## Takeoff\n| Item | Size |\n| --- | --- |\n| **Door** | `36 in` |\n> Keep clear");
 expect(blocks.map(b=>b.kind)).toEqual(['heading','table','quote']);
 expect(blocks[1].rows?.[1]).toEqual([[{kind:'bold',text:'Door'}],[{kind:'spec',text:'36 in'}]]);
 expect(blocks[2].text).toBe('Keep clear');
});
it('segments reasoning at headings and paragraphs',()=>{
 expect(reasoningSteps('**Checking doorway clearances**\nMeasure width.\n\n## Drafting layout\n Place sofa.').map(s=>s.title)).toEqual(['Checking doorway clearances','Drafting layout']);
});
