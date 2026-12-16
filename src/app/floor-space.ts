import { createSystem } from '@iwsdk/core';
import { debugLog } from './debug-report.js';
import { xrLog } from './xr-session-log.js';
import { FloorLeveller, type LevelFrame, type LevelSession, type LevelSpace } from './floor-level.js';

/**
 * Quest asks for a boundary (room-scale or stationary) for any session
 * tracked in a floor space it keeps inside the boundary. The `unbounded`
 * space is not tied to a boundary, so the app asks for it first (see
 * iwsdk.config.json) and falls back to `local-floor` where it is missing.
 *
 * An unbounded space's origin need not sit on the floor, and the whole app
 * works in floor-level coordinates (y = 0 on the floor). So once the session
 * runs, this finds where the floor-level origin is inside the unbounded space
 * and switches tracking to an unbounded space shifted onto it: floor
 * coordinates, no boundary. The logic (and its session guards) lives in
 * FloorLeveller.
 */
/**
 * Whether this session's floor-level space is in place: nothing should place
 * the plan in room coordinates before it is (see RoomLock). `resets` counts
 * reference-space resets (tracking moved the origin), after which it is
 * levelled again and `ready` goes false until then.
 */
/**
 * Ask for a fresh 'unbounded' space and track in it, levelled again. Quest can
 * bring its boundary back when the headset is taken off and put on while the
 * session keeps running, and tells the page nothing; this tests whether a new
 * unbounded space hides it again. Resolves whether it is in use.
 */
export let renewUnbounded: () => Promise<boolean> = () => Promise.resolve(false);

export const floorSpaceState = { session: null as XRSession | null, ready: false, resets: 0, localFloor: null as LevelSpace | null };

export class FloorSpaceSystem extends createSystem({}) {
  private leveller!: FloorLeveller;

  init(): void {
    const xr = this.world.renderer.xr;
    this.leveller = new FloorLeveller(
      {
        getReferenceSpace: () => xr.getReferenceSpace() as LevelSpace | null,
        setReferenceSpace: (space) => xr.setReferenceSpace(space as unknown as XRReferenceSpace),
        offset: (base, t) => {
          const p = t as unknown as XRRigidTransform;
          return (base as unknown as XRReferenceSpace).getOffsetReferenceSpace(new XRRigidTransform(p.position, p.orientation)) as LevelSpace;
        },
        status: (text) => (debugLog.live.referenceSpace = text),
        log: (message) => console.info(message),
      },
      floorSpaceState,
    );
    renewUnbounded = async () => {
      const session = xr.getSession();
      if (!session?.enabledFeatures?.includes('unbounded')) return false;
      const space = await session.requestReferenceSpace('unbounded');
      if (xr.getSession() !== session) return false;
      this.leveller.rebase(space as unknown as LevelSpace);
      xrLog('tracking switched to the new unbounded space (Settings)');
      return true;
    };
  }

  update(): void {
    const xr = this.world.renderer.xr;
    this.leveller.update(xr.getSession() as unknown as LevelSession | null, xr.getFrame() as unknown as LevelFrame | null);
  }
}
