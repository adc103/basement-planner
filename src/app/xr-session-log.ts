import { debugLog } from './debug-report.js';

/**
 * What the browser and the app did with the XR session, in order: start and
 * end, visibility (taking the headset off and on), every reference space asked
 * for and every tracking reset. Quest decides from these when to show the
 * boundary, so the report has to show them exactly.
 */
const MAX = 60;
const events: string[] = [];

export function xrLog(text: string): void {
  events.push(`${new Date().toISOString().slice(11, 23)} ${text}`);
  if (events.length > MAX) events.shift();
}

let installed = false;

/** Record every reference-space request on any session, whoever makes it (the app, IWSDK, three). */
export function installXRSessionLog(): void {
  if (installed || typeof XRSession === 'undefined') return;
  installed = true;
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
  debugLog.sections.push(() => ['XR session events (newest last):', ...(events.length ? events : ['none']).map((e) => `  ${e}`)]);
}

/** A session started: its mode and features, then its visibility changes and end. */
export function logXRSession(session: XRSession & { enabledFeatures?: readonly string[] }, mode: string | undefined): void {
  xrLog(`session started (${mode ?? 'mode unknown'}; ${(session.enabledFeatures ?? []).join(',') || 'features unknown'}), ${session.visibilityState}`);
  const onVisibility = () => xrLog(`visibility: ${session.visibilityState}`);
  const onEnd = () => {
    xrLog('session ended');
    session.removeEventListener('visibilitychange', onVisibility);
    session.removeEventListener('end', onEnd);
  };
  session.addEventListener('visibilitychange', onVisibility);
  session.addEventListener('end', onEnd);
}
