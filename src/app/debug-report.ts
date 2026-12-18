import { loadAIConfig, redactAISecrets } from '../ai/config.js';

/**
 * What to send when something goes wrong on the headset: recent errors, what
 * was loaded, and the frame rate, as plain text you can paste anywhere.
 * Errors are kept from page load (console.error, uncaught errors, rejected
 * promises), newest last.
 */
const MAX_ERRORS = 20;

export interface ErrorEntry {
  at: string;
  text: string;
}

export const debugLog = {
  errors: [] as ErrorEntry[],
  /** Bumped on every new error so the app can show a notice once. */
  version: 0,
  /** Live numbers other systems fill in (fps, splat state ...). */
  live: {} as Record<string, string | number | boolean>,
  /** Recent performance summaries (one every couple of seconds in AR), newest last. */
  perf: [] as string[],
  /** More report sections, each read when the report is made (the frame profile). */
  sections: [] as (() => string[])[],
};

// Only the most recent displayed answer, in memory. Never retain the prompt,
// attachments, raw tool arguments, or streamed reasoning here.
let lastReply: string[] = [];
export function clearDebugReply(): void {
  lastReply = [];
}

export function recordDebugReply(reply: string, photos: number, measurements: readonly string[]): void {
  const clean = redactReport(reply).replace(/data:[^\s,]+;base64,[A-Za-z0-9+\/=]+/gi, '[attachment]');
  const body = clean.length > 8000 ? clean.slice(0, 8000) + '… [truncated]' : clean;
  lastReply = [
    `Latest AI reply (${new Date().toISOString()}, photos=${photos}, measurement calls=${measurements.join(', ') || 'none'})`,
    ...body.split(/\r?\n/).map(line => '  | ' + line),
  ];
}

function record(text: string): void {
  debugLog.errors.push({ at: new Date().toISOString().slice(11, 19), text: redactReport(text).slice(0, 400) });
  if (debugLog.errors.length > MAX_ERRORS) debugLog.errors.shift();
  debugLog.version++;
}

function describe(v: unknown): string {
  if (v instanceof Error) return `${v.message}${v.stack ? ` @ ${v.stack.split('\n')[1]?.trim() ?? ''}` : ''}`;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

let installed = false;

/** Start collecting errors. Call once, early. */
export function installErrorLog(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    record(args.map(describe).join(' '));
    original(...args);
  };
  window.addEventListener('error', (e) => record(`uncaught: ${e.message} (${e.filename?.split('/').pop()}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => record(`rejected: ${describe(e.reason)}`));
}

export interface ReportInput {
  plan: { walls: number; real: number; removed: number; openings: number; rooms: number; updatedAt: string };
  capture: string;
  xr: string;
}

function redactReport(text: string): string {
  return redactAISecrets(text).replace(/([?&](?:code|state|api[_-]?key|token)=)[^&#\s)"']+/gi, '$1[redacted]');
}

function reportUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return url.origin + url.pathname;
  } catch {
    return redactReport(raw);
  }
}

/** The report text. Pure apart from reading debugLog. */
export function buildReport(input: ReportInput, env: { userAgent: string; url: string; version: string }): string {
  loadAIConfig(); // Register a saved key even if the workspace has never opened.
  const lines = [
    `Basement Planner debug report ${new Date().toISOString()}`,
    `App ${env.version}  ${reportUrl(env.url)}`,
    `Browser ${env.userAgent}`,
    `XR ${input.xr}`,
    `Plan: ${input.plan.walls} walls (${input.plan.real} real, ${input.plan.removed} to remove), ${input.plan.openings} doors/openings, ${input.plan.rooms} rooms; saved ${input.plan.updatedAt}`,
    `Capture: ${input.capture}`,
    `Live: ${Object.entries(debugLog.live).map(([k, v]) => `${k}=${v}`).join('  ') || '(none)'}`,
    ...lastReply,
    `Performance (every 2 s, newest last; ms):`,
    ...(debugLog.perf.length ? debugLog.perf.map((l) => `  ${l}`) : ['  none yet (enter AR)']),
    ...debugLog.sections.flatMap((section) => {
      try {
        return section();
      } catch (err) {
        return [`(a report section failed: ${describe(err)})`];
      }
    }),
    `Errors (${debugLog.errors.length}):`,
    ...(debugLog.errors.length ? debugLog.errors.map((e) => `  ${e.at} ${e.text}`) : ['  none']),
  ];
  return redactReport(lines.join('\n'));
}
