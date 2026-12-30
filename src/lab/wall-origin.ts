/** Horizontal pose in floor coordinates. The floor leveller owns height and tilt. */
type Pose = { x: number; z: number; yaw: number };
const identity: Pose = { x: 0, z: 0, yaw: 0 };

function flat(t: XRRigidTransform): Pose {
  return { x: t.position.x, z: t.position.z, yaw: Math.atan2(t.matrix[8]!, t.matrix[10]!) };
}

function compose(a: Pose, b: Pose): Pose {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  return { x: a.x + c * b.x + s * b.z, z: a.z - s * b.x + c * b.z, yaw: a.yaw + b.yaw };
}

function inverse(p: Pose): Pose {
  return compose({ ...identity, yaw: -p.yaw }, { x: -p.x, z: -p.z, yaw: 0 });
}

/** One session-only anchor, created in local-floor because Quest cannot anchor
 * unbounded space. Change the renderer's reference space only after a reset.
 * This keeps all measurements, undo history and controller rays in one frame. */
export class WallOrigin {
  private floor: XRReferenceSpace | null = null;
  private anchor: XRAnchor | null = null;
  private anchorToRoom: Pose | null = null;
  private offset = identity;
  get correction(): Readonly<Pose> { return this.offset; }
  private reported: Pose | null = null;
  private disposed = false;

  private readonly onReset = (event: XRReferenceSpaceEvent) => {
    // WebXR reports the NEW native origin in the OLD frame. We need the reverse.
    this.reported = event.transform ? compose(inverse(flat(event.transform)), this.reported ?? this.offset) : null;
  };

  start(frame: XRFrame, floor: XRReferenceSpace): void {
    this.floor = floor;
    floor.addEventListener('reset', this.onReset);
    if (!frame.createAnchor) return;
    try {
      frame.createAnchor(new XRRigidTransform(), floor).then(anchor => {
        if (this.disposed) anchor.delete();
        else this.anchor = anchor;
      }).catch(() => { /* The runtime may still supply a reset transform. */ });
    } catch { /* Anchors are optional. */ }
  }

  /** Read one baseline pose, then wait until the next reset to locate it again. */
  calibrate(frame: XRFrame): void {
    if (!this.anchor || this.anchorToRoom) return;
    const pose = frame.getPose(this.anchor.anchorSpace, this.floor!);
    if (pose && !pose.emulatedPosition) this.anchorToRoom = compose(inverse(flat(pose.transform)), this.offset);
  }

  /** Base is the newly levelled, uncorrected reference space. Null while unlocated. */
  restore(frame: XRFrame, base: XRReferenceSpace): XRReferenceSpace | null {
    let offset = this.reported;
    if (this.anchor && this.anchorToRoom) {
      const pose = frame.getPose(this.anchor.anchorSpace, this.floor!);
      if (pose && !pose.emulatedPosition) offset = compose(flat(pose.transform), this.anchorToRoom);
    }
    if (!offset) return null;
    this.offset = offset;
    this.reported = null;
    return base.getOffsetReferenceSpace(new XRRigidTransform(
      { x: offset.x, z: offset.z }, { y: Math.sin(offset.yaw / 2), w: Math.cos(offset.yaw / 2) },
    ));
  }

  dispose(): void {
    this.disposed = true;
    this.floor?.removeEventListener('reset', this.onReset);
    this.anchor?.delete();
    this.anchor = null;
  }
}
