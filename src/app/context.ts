import { IDENTITY, type PlanTransform } from '../core/alignment.js';
import type { PlanSession } from './planSession.js';

/**
 * The plan session and the plan-to-room transform, shared by the systems.
 * Plan data is too large for ECS fields, so it lives here; small UI state the
 * CLI should see (tool, display, counts) lives in the AppState component.
 */
export interface AppContext {
  session: PlanSession;
  /** Plan (inches) to room floor (meters). Identity until the plan is aligned. */
  transform: PlanTransform;
}

let current: AppContext | null = null;

export function setAppContext(ctx: AppContext): void {
  current = ctx;
}

export function appContext(): AppContext {
  if (!current) throw new Error('App context used before the plan session was created.');
  return current;
}

export function createAppContext(session: PlanSession): AppContext {
  const ctx = { session, transform: { ...IDENTITY } };
  setAppContext(ctx);
  return ctx;
}
