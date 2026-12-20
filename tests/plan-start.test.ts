import { expect, it, vi } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { addWallBetween } from '../src/core/ops';
import { setupPlanPage } from '../src/page/plan-page';

it('replaces setup with a drawing and takeoff, then clears both on undo', () => {
  const session = createPlanSession({ storage: { getItem: () => null, setItem: () => {} } });
  const elements = new Map(['plan-drawer', 'plan-svg', 'plan-takeoff', 'plan-exports', 'plan-rooms']
    .map(id => [id, { innerHTML: '', hidden: false }] as const));
  const doc = { getElementById: (id: string) => elements.get(id) ?? null } as unknown as Document;
  vi.useFakeTimers();
  const cleanup = setupPlanPage(session, doc);
  try {
    const drawing = elements.get('plan-svg')!;
    const totals = elements.get('plan-takeoff')!;
    const actions = elements.get('plan-exports')!;
    expect(drawing.innerHTML).toContain('plan-start');
    expect(actions.hidden).toBe(true);
    session.store.edit('wall', plan => {
      addWallBetween(plan, { x: 0, y: 0 }, { x: 96, y: 0 }, { height: 96, thickness: 4.5 });
    });
    vi.advanceTimersByTime(250);
    expect(drawing.innerHTML).toContain('<svg');
    expect(totals.innerHTML).toContain('Drywall');
    expect(actions.hidden).toBe(false);
    session.store.undo();
    vi.advanceTimersByTime(250);
    expect(drawing.innerHTML).toContain('plan-start');
    expect(totals.innerHTML).toBe('');
    expect(actions.hidden).toBe(true);
  } finally {
    cleanup();
    session.dispose();
    vi.useRealTimers();
  }
});
