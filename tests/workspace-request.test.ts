import { describe, expect, it } from 'vitest';
import { WorkspaceRequest } from '../src/ui/workspace-request';
import { HISTORY_LIMIT } from '../src/ai/service';
import type { PlanSession } from '../src/app/planSession';

const session = () => ({ aiRequestPending: false }) as PlanSession;

describe('workspace request', () => {
  it('drops a late answer to a cancelled or replaced request', () => {
    const r = new WorkspaceRequest<string>();
    const s = session();
    const first = r.start(s, 'bubble 1');
    expect(r.busy && s.aiRequestPending).toBe(true);
    expect(r.cancel()).toBe('bubble 1');
    expect(first.signal.aborted && !r.busy && !s.aiRequestPending).toBe(true);
    expect(r.current(first)).toBe(false);
    const second = r.start(s, 'bubble 2');
    expect(r.end(first)).toBe(false);
    expect(r.current(second)).toBe(true);
    expect(r.end(second)).toBe(true);
    expect(r.message).toBeUndefined();
  });
  it('shows each new second once per stage', () => {
    const r = new WorkspaceRequest();
    r.start(session(), undefined);
    expect(r.tick()).toBeNull();
    r.setStage('waiting');
    expect(r.tick()).toBe(0);
    expect(r.tick()).toBeNull();
    r.setStage('checking');
    expect(r.tick()).toBe(0);
  });
  it('keeps the last turns in full and summarizes older ones', () => {
    const r = new WorkspaceRequest();
    for (let i = 0; i <= HISTORY_LIMIT; i++) r.remember(`ask ${i}`, `reply ${i}`);
    expect(r.history).toHaveLength(HISTORY_LIMIT);
    expect(r.history[0]!.prompt).toBe('ask 1');
    expect(r.olderHistory).toContain('ask 0');
    r.forget();
    expect(r.history).toHaveLength(0);
    expect(r.olderHistory).toBe('');
  });
});
