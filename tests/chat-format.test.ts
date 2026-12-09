import { describe, expect, it } from 'vitest';
import { chatBlocks, headsetText } from '../src/ui/chat-format';

describe('headset chat formatting', () => {
  it('uses supported punctuation for model and keyboard text', () => {
    expect(headsetText('“Door”—it’s 32 in…')).toBe('"Door"-it\'s 32 in...');
  });

  it('keeps headings, paragraphs, and list items distinct', () => {
    expect(chatBlocks('# Room plan\n\nFirst line\ncontinues here.\n\n- **Door** is 32 in.\n2. Leave clearance.')).toEqual([
      { kind: 'heading', text: 'Room plan' },
      { kind: 'text', text: 'First line continues here.' },
      { kind: 'list', text: '- Door is 32 in.' },
      { kind: 'list', text: '2. Leave clearance.' },
    ]);
  });

  it('keeps code and literal tags as text and strips link markup', () => {
    expect(chatBlocks('[Wall note](https://example.invalid) <img>\n\n```text\n  keep **literal** text\n```')).toEqual([
      { kind: 'text', text: 'Wall note <img>' },
      { kind: 'code', text: '  keep **literal** text' },
    ]);
  });
});
