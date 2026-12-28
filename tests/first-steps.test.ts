import { describe, expect, it } from 'vitest';
import { FIRST_STEP, firstStepCard, nextFirstStep } from '../src/core/first-steps.js';

const now = { menuSeen: false, walls: 2, wallsAtStart: 2, moved: false };
describe('first steps', () => {
  it('goes menu, wall, move, done as each one happens', () => {
    expect(nextFirstStep(FIRST_STEP.menu, now)).toBe(FIRST_STEP.menu);
    expect(nextFirstStep(FIRST_STEP.menu, { ...now, menuSeen: true })).toBe(FIRST_STEP.wall);
    expect(nextFirstStep(FIRST_STEP.wall, { ...now, menuSeen: true })).toBe(FIRST_STEP.wall);
    expect(nextFirstStep(FIRST_STEP.wall, { ...now, walls: 3 })).toBe(FIRST_STEP.move);
    expect(nextFirstStep(FIRST_STEP.move, { ...now, walls: 3 })).toBe(FIRST_STEP.move);
    expect(nextFirstStep(FIRST_STEP.move, { ...now, walls: 3, moved: true })).toBe(FIRST_STEP.done);
  });
  it('skips ahead for someone who draws a wall before opening the menu, and stays off when off', () => {
    expect(nextFirstStep(FIRST_STEP.menu, { ...now, walls: 3 })).toBe(FIRST_STEP.move);
    expect(nextFirstStep(FIRST_STEP.off, { ...now, walls: 3, moved: true })).toBe(FIRST_STEP.off);
  });
  it('names the button the person has: pinch or trigger', () => {
    expect(firstStepCard(FIRST_STEP.wall, true, false, true).body).toContain('pinch');
    expect(firstStepCard(FIRST_STEP.wall, true, false, false).body).toContain('trigger');
    expect(firstStepCard(FIRST_STEP.move, true, false, false).body).toContain('Done');
  });
});
