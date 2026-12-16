import type { World } from '@iwsdk/core';
import { xrLog } from './xr-session-log.js';

/**
 * End this AR session and start a new one. Quest brings its boundary back when
 * the headset comes off and on, and only a new session hides it again; this is
 * what a reload does, without losing the page. Call it from a press: starting
 * a session needs one. If the browser still refuses, its own Enter pill is
 * offered again (iwsdk.config.json offer: always), so one tap brings AR back.
 */
export async function restartXR(world: World): Promise<void> {
  const session = world.renderer.xr.getSession();
  if (!session) return;
  xrLog('Restart AR pressed: ending this session to start a new one');
  await new Promise<void>((ended) => {
    session.addEventListener('end', () => ended(), { once: true });
    void session.end().catch(() => ended());
  });
  // IWSDK clears world.session in its own end handler.
  for (let i = 0; i < 50 && world.session; i++) await new Promise((r) => setTimeout(r, 20));
  world.launchXR();
}
