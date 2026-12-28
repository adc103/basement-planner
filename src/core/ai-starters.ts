import { isPlainModel } from './finishes.js';
import type { Plan } from './plan.js';

/** Said by the button on an item's panel too. */
export const MAKE_REALISTIC = 'Make it realistic';

export type Starters = { title: string; actions: readonly [string, string, string] };
export const general: Starters = {
  title: 'What would you like to try?',
  actions: ['Furnish this room', 'Check clearances', 'Material takeoff'],
};

// Labels are the exact requests. Compute only when context changes.
export function startersFor(plan: Plan, kind: string, id: string, photos: number, files: number, marks: number): Starters {
  if (photos) return {
    title: photos === 1 ? 'Work from this photo' : 'Work from these photos',
    actions: ['Suggest a matching color palette', 'Identify the visible finishes', 'What details need measuring?'],
  };
  if (files) return {
    title: 'Use the attached reference',
    actions: ['Summarize the key dimensions', 'Compare this with my plan', 'What information is missing?'],
  };
  if (marks) return {
    title: marks === 1 ? 'Explore this spot' : 'Explore the marked area',
    actions: ['What would fit here?', 'Check clearances around my marks', 'Suggest a layout for this area'],
  };
  if (id && kind === 'wall') {
    const wall = plan.walls.find(w => w.id === id);
    if (wall?.demolish) return {
      title: 'Review the proposed removal',
      actions: ['What would change in the layout?', 'Which openings are affected?', 'What measurements should I verify?'],
    };
    if (wall) return {
      title: wall.kind === 'existing' ? 'Explore this existing wall' : 'Explore this planned wall',
      actions: ['How long is this wall?', 'Suggest paint colors for this wall', 'What furniture fits along this wall?'],
    };
  }
  if (id && kind === 'fixture') {
    const item = plan.fixtures.find(f => f.id === id);
    if (item?.category === 'panel') return {
      title: 'Review access to this panel',
      actions: ['Show the planned clearance', 'What might block access?', 'What measurements are missing?'],
    };
    if (item && item.shape !== 'point') return {
      title: item.kind === 'real' ? 'Explore this existing object' : 'Explore this planned object',
      actions: item.kind === 'real' ? ['How wide is it?', 'Check the space around it', 'Suggest a matching finish']
        : [isPlainModel(plan, item) ? MAKE_REALISTIC : 'Add more detail to it', 'Check the space around it', 'Suggest a matching finish'],
    };
  }
  if (id && kind === 'door') {
    const opening = plan.openings.find(o => o.id === id);
    if (opening) return {
      title: 'Review this opening',
      actions: ['How wide is this opening?', 'How tall is this opening?',
        opening.type === 'door' ? 'Check the door swing' : 'What fits near this opening?'],
    };
  }
  if (id && kind === 'cutout' && plan.cutouts.some(c => c.id === id)) return {
    title: 'Review this cutout',
    actions: ['What are its dimensions?', 'How high is it above the floor?', 'What is close to this cutout?'],
  };
  if (id && kind === 'room' && plan.rooms.some(r => r.id === id)) return {
    title: 'Plan this room',
    actions: ['Furnish this room', 'Suggest flooring for this room', 'How much flooring do I need?'],
  };
  if (kind === 'floor') return {
    title: 'Finish the whole floor',
    actions: ['Suggest flooring for a basement', 'How much flooring do I need?', 'Compare vinyl plank and carpet'],
  };
  return general;
}
