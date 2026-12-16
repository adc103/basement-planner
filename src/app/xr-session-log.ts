import { debugLog } from './debug-report.js';

/**
 * What the browser and the app did with the XR session, in order: start and
 * end, visibility (taking the headset off and on), every reference space asked
 * for and every tracking reset. Quest decides from these when to show the
 * boundary, so the report has to show them exactly.
 */
const MAX = 80;
// Kept in this browser, so a reload (or Quest reloading the page after sleep) doesn't lose what came before it.
const KEY = 'bp:xr-session-log';
const events: string[] = load();

function load(): string[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((e): e is string => typeof e === 'string').slice(-MAX) : [];
  } catch {
    return [];
  }
}

export function xrLog(text: string): void {
  events.push(`${new Date().toISOString().slice(5, 23).replace('T', ' ')} ${text}`);
  if (events.length > MAX) events.shift();
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(events));
  } catch {
    /* storage full or blocked: keep the in-memory log */
  }
}

let installed = false;

/** Record every reference-space request on any session, whoever makes it (the app, IWSDK, three). */
export function installXRSessionLog(): void {
  if (installed) return;
  installed = true;
  // The page's own life: a reload, the headset sleeping (hidden) and waking (visible).
  const nav = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  xrLog(`page loaded${nav ? ` (${nav.type})` : ''}`);
  document.addEventListener('visibilitychange', () => xrLog(`page ${document.visibilityState}`));
  addEventListener('pagehide', () => xrLog('page closing or frozen'));
  debugLog.sections.push(() => ['XR session events, across reloads (newest last; month-day UTC):', ...(events.length ? events : ['none']).map((e) => `  ${e}`)]);
  if (typeof XRSession === 'undefined') return;
  const request = XRSession.prototype.requestReferenceSpace;
  XRSession.prototype.requestReferenceSpace = function (this: XRSession, type: XRReferenceSpaceType) {
    return request.call(this, type).then(
      (space) => {
        xrLog(`asked for '${type}' space: ok`);
        space.addEventListener('reset', () => xrLog(`'${type}' space reset (tracking moved its origin)`));
        return space;
      },
      (err: unknown) => {
        xrLog(`asked for '${type}' space: failed (${err instanceof Error ? err.message : String(err)})`);
        throw err;
      },
    );
  };
}

/** A session started: its mode and features, then its visibility changes and end. */
export function logXRSession(session: XRSession & { enabledFeatures?: readonly string[] }, mode: string | undefined): void {
  xrLog(`session started (${mode ?? 'mode unknown'}; ${(session.enabledFeatures ?? []).join(',') || 'features unknown'}), ${session.visibilityState}`);
  const onVisibility = () => xrLog(`visibility: ${session.visibilityState}`);
  // Hands and controllers appear and disappear as the headset comes off and on.
  const name = (s: XRInputSource) => `${s.handedness} ${s.hand ? 'hand' : 'controller'}`;
  const onInputs = (e: XRInputSourcesChangeEvent) =>
    xrLog(
      `inputs:${e.added.length ? ` added ${[...e.added].map(name).join(', ')}` : ''}${e.removed.length ? ` removed ${[...e.removed].map(name).join(', ')}` : ''}`,
    );
  const onEnd = () => {
    xrLog('session ended');
    session.removeEventListener('visibilitychange', onVisibility);
    session.removeEventListener('inputsourceschange', onInputs);
    session.removeEventListener('end', onEnd);
  };
  session.addEventListener('visibilitychange', onVisibility);
  session.addEventListener('inputsourceschange', onInputs);
  session.addEventListener('end', onEnd);
}
