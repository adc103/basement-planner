import { createSystem } from '@iwsdk/core';
import { debugLog } from './debug-report.js';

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
 * coordinates, no boundary.
 */
export class FloorSpaceSystem extends createSystem({}) {
  private session: XRSession | null = null;
  private floor: XRReferenceSpace | null = null;
  private done = false;
  private asked = false;

  update(): void {
    const xr = this.world.renderer.xr;
    const session = xr.getSession();
    if (session !== this.session) {
      this.session = session;
      this.floor = null;
      this.done = false;
      this.asked = false;
      debugLog.live.referenceSpace = session ? 'starting' : 'none';
    }
    if (!session || this.done) return;
    const features = (session as XRSession & { enabledFeatures?: string[] }).enabledFeatures ?? [];
    if (!features.includes('unbounded')) {
      // Fell back (no unbounded on this device): IWSDK already tracks in local-floor.
      this.done = true;
      debugLog.live.referenceSpace = 'local-floor (no unbounded)';
      console.info(`[xr] reference space: ${debugLog.live.referenceSpace}`);
      return;
    }
    if (!this.asked) {
      this.asked = true;
      session
        .requestReferenceSpace('local-floor')
        .then((s) => (this.floor = s))
        .catch(() => {
          this.done = true;
          debugLog.live.referenceSpace = 'unbounded (no local-floor to level it)';
        });
      return;
    }
    const base = xr.getReferenceSpace();
    const frame = xr.getFrame() as XRFrame | null;
    if (!this.floor || !base || !frame) return;
    // Where the floor-level origin is, seen from the unbounded space.
    const pose = frame.getPose(this.floor, base);
    if (!pose) return;
    const t = pose.transform;
    xr.setReferenceSpace(base.getOffsetReferenceSpace(new XRRigidTransform(t.position, t.orientation)));
    this.done = true;
    debugLog.live.referenceSpace = `unbounded, levelled to the floor (origin was ${t.position.y.toFixed(2)} m off)`;
    console.info(`[xr] reference space: ${debugLog.live.referenceSpace}`);
  }
}
