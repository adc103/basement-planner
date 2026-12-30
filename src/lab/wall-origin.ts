import { Matrix4 } from '@iwsdk/core';

/** Keep one immutable room coordinate system. The camera, hands and depth
 * move into it together. Never transform individual walls or past samples. */
export class WallOrigin {
  readonly roomFromBase = new Matrix4();
  private readonly roomFromAnchor = new Matrix4();
  private readonly scratch = new Matrix4();
  private floor: XRReferenceSpace | null = null;
  private anchor: XRAnchor | null = null;
  private calibrated = false;
  private reported: Matrix4 | null = null;
  private disposed = false;
  tracking: 'unanchored' | 'tracked' | 'lost' = 'unanchored';

  private readonly onReset = (event: XRReferenceSpaceEvent) => {
    // WebXR reports the new floor in the old floor. After re-levelling, the
    // new base coincides with the new floor. Only used without an anchor pose.
    this.reported = event.transform
      ? (this.reported ?? this.roomFromBase.clone()).multiply(this.scratch.fromArray(event.transform.matrix))
      : null;
  };

  start(frame: XRFrame, floor: XRReferenceSpace): void {
    this.floor = floor;
    floor.addEventListener('reset', this.onReset);
    if (!frame.createAnchor) return;
    try {
      frame.createAnchor(new XRRigidTransform(), floor).then(anchor => {
        if (this.disposed) anchor.delete();
        else this.anchor = anchor;
      }).catch(() => { /* Anchors are optional. */ });
    } catch { /* Some runtimes expose the method without granting anchors. */ }
  }

  /** Create in local-floor, but locate in the active rendering base every
   * frame. The two can drift apart without a reset. Absolute poses avoid
   * accumulating corrections. Never calibrate against a post-reset jump. */
  update(frame: XRFrame, base: XRReferenceSpace, restoring: boolean): boolean {
    const pose = this.anchor && frame.getPose(this.anchor.anchorSpace, base);
    if (pose && !pose.emulatedPosition && (!restoring || this.calibrated)) {
      const baseFromAnchor = this.scratch.fromArray(pose.transform.matrix);
      if (!this.calibrated) {
        this.roomFromAnchor.multiplyMatrices(this.roomFromBase, baseFromAnchor);
        this.calibrated = true;
      }
      this.roomFromBase.multiplyMatrices(this.roomFromAnchor, baseFromAnchor.invert());
      this.tracking = 'tracked';
    } else {
      this.tracking = this.calibrated ? 'lost' : 'unanchored';
      if (restoring) {
        if (!this.reported) return false;
        this.roomFromBase.copy(this.reported);
      }
    }
    this.reported = null;
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.floor?.removeEventListener('reset', this.onReset);
    this.anchor?.delete();
    this.anchor = null;
  }
}
