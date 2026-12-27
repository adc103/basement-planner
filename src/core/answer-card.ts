import type { Proposal } from './proposal.js';
import { SpatialSurfaceSchema, type SpatialSurface } from './spatialUI.js';

type FocusKind = 'wall' | 'door' | 'cutout' | 'fixture' | 'room';
type Point = { x: number; y: number; z: number };

/** The first sentences of a reply that fit on a card (plain text, about two lines). */
export function cardNote(reply: string, limit = 220): string {
  const text = reply
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > limit / 3 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(' ')) + '...';
}

function title(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= 48 ? t : t.slice(0, 45).replace(/\s+\S*$/, '') + '...';
}

/**
 * The card an answer from Ask here shows in the room when the model sent no
 * card of its own: anchored at what the answer is about (its first focus),
 * else where you pointed, else in front of you. A proposal gets Apply and
 * Discard; a plain answer gets OK. Both get Ask AI, for the whole reply.
 */
export function answerSurface(
  answer: { camera?: boolean; proposal?: Proposal; focus?: readonly { kind: FocusKind; id: string }[] },
  pointed: Point | null,
): SpatialSurface {
  const focus = answer.focus?.[0];
  return SpatialSurfaceSchema.parse({
    id: 'ask-here-answer',
    title: title(answer.proposal?.summary ?? 'AI'),
    anchor: focus
      ? { kind: 'element', targetKind: focus.kind, id: focus.id }
      : pointed
        ? { kind: 'point', x: pointed.x, y: pointed.y, z: Math.max(0, pointed.z) }
        : { kind: 'viewer' },
    blocks: [
      {
        kind: 'actions',
        items: [
          ...(answer.proposal
            ? [
                { label: 'Apply', variant: 'primary', action: { kind: 'applyProposal' } },
                { label: 'Discard', variant: 'secondary', action: { kind: 'discardProposal' } },
              ]
            : answer.camera ? [{ label: 'Camera', variant: 'primary', action: { kind: 'openCamera' } }]
            : [{ label: 'OK', variant: 'secondary', action: { kind: 'dismiss' } }]),
          // The card shows the reply's first sentences; the chat has all of it.
          { label: 'Ask AI', variant: 'secondary', action: { kind: 'openChat' } },
        ],
      },
    ],
  });
}
