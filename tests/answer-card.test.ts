import { describe, expect, it } from 'vitest';
import { answerSurface, cardNote } from '../src/core/answer-card';

describe('Ask here answer card', () => {
  it('keeps whole sentences that fit, without Markdown', () => {
    const reply = '**Added** a 7 ft couch facing the TV. It leaves 36 in to the door. ' + 'More detail. '.repeat(30);
    const note = cardNote(reply);
    expect(note.startsWith('Added a 7 ft couch facing the TV.')).toBe(true);
    expect(note.length).toBeLessThanOrEqual(220);
    expect(note.endsWith('.')).toBe(true);
    expect(cardNote('Short answer.')).toBe('Short answer.');
  });

  it('anchors at the focus, else where you pointed, else in front of you', () => {
    const proposal = { summary: 'Add a sectional couch facing the television wall in the family room', changes: [] };
    const atFocus = answerSurface({ proposal: proposal as never, focus: [{ kind: 'fixture', id: 'couch' }] }, null);
    expect(atFocus.anchor).toEqual({ kind: 'element', targetKind: 'fixture', id: 'couch' });
    expect(atFocus.title.length).toBeLessThanOrEqual(48);
    expect(atFocus.blocks[0]).toMatchObject({
      kind: 'actions',
      items: [{ label: 'Apply' }, { label: 'Discard' }, { label: 'Ask AI', action: { kind: 'openChat' } }],
    });
    expect(answerSurface({}, { x: 10, y: 20, z: -1 }).anchor).toEqual({ kind: 'point', x: 10, y: 20, z: 0 });
    const plain = answerSurface({}, null);
    expect(plain.anchor).toEqual({ kind: 'viewer' });
    expect(plain.blocks[0]).toMatchObject({
      kind: 'actions',
      items: [{ label: 'OK', action: { kind: 'dismiss' } }, { label: 'Ask AI' }],
    });
  });
});
