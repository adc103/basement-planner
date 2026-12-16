/**
 * Levelling the session's tracking space onto the floor, as a small state
 * machine with no IWSDK or Three imports, so its timing can be tested with
 * mocked sessions (see FloorSpaceSystem for why it is needed).
 *
 * Every async result is tied to the session that asked for it: a
 * `local-floor` request from a session that has since ended is ignored,
 * whether it succeeds or fails, so it can never mark a newer session's floor
 * space ready or hand it the old session's space.
 */

/** The bits of XRReferenceSpace / XRSession / XRFrame used here. */
export interface LevelSpace {
  addEventListener(type: 'reset', fn: () => void): void;
  removeEventListener(type: 'reset', fn: () => void): void;
}
export interface LevelSession {
  enabledFeatures?: readonly string[];
  requestReferenceSpace(type: 'local-floor'): Promise<LevelSpace>;
}
export interface LevelPose {
  position: { y: number };
}
export interface LevelFrame {
  getPose(space: LevelSpace, base: LevelSpace): { transform: LevelPose } | null | undefined;
}
export interface LevelDeps {
  getReferenceSpace(): LevelSpace | null;
  setReferenceSpace(space: LevelSpace): void;
  /** `base` shifted by `transform` (getOffsetReferenceSpace). */
  offset(base: LevelSpace, transform: LevelPose): LevelSpace;
  /** Shown in the debug report. */
  status(text: string): void;
  log(message: string): void;
}

/** Shared with RoomLock: whether this session's floor-level space is in place. */
export interface FloorSpaceState {
  session: unknown;
  ready: boolean;
  resets: number;
  /**
   * The session's own `local-floor` space, when it has one. Quest can't make
   * anchors relative to `unbounded` spaces (createAnchor fails with "Anchor
   * creation failed"), so anchors are made relative to this instead.
   */
  localFloor: LevelSpace | null;
}

export class FloorLeveller {
  private session: LevelSession | null = null;
  private floor: LevelSpace | null = null;
  private done = false;
  private asked = false;
  private base: LevelSpace | null = null;

  constructor(
    private deps: LevelDeps,
    readonly state: FloorSpaceState,
  ) {}

  private onReset = () => {
    // Tracking moved the origin: level again, and hold the plan until its anchor reports in the new space.
    this.state.resets++;
    this.state.ready = false;
    this.done = false;
    this.deps.status('reset; levelling again');
    this.deps.log('[xr] reference space reset');
    // Back to the unbounded space it came from, then level it again.
    if (this.base) this.deps.setReferenceSpace(this.base);
  };

  /**
   * Track in a fresh space (a newly requested 'unbounded' one) and level it
   * again; until then the plan waits, as after a reset.
   */
  rebase(space: LevelSpace): void {
    if (!this.session) return;
    this.base?.removeEventListener('reset', this.onReset);
    this.base = null;
    this.deps.setReferenceSpace(space);
    this.state.resets++;
    this.state.ready = false;
    this.done = false;
    this.deps.status('new unbounded space; levelling again');
  }

  /** Watch the space tracking is relative to for resets (once per session). */
  private listen(space: LevelSpace | null): void {
    if (!space || this.base) return;
    this.base = space;
    space.addEventListener('reset', this.onReset);
  }

  /** Each frame: the current session (null outside XR) and its frame. */
  update(session: LevelSession | null, frame: LevelFrame | null): void {
    if (session !== this.session) {
      this.base?.removeEventListener('reset', this.onReset);
      this.base = null;
      this.session = session;
      this.floor = null;
      this.done = false;
      this.asked = false;
      this.state.session = session;
      this.state.ready = false;
      this.state.localFloor = null;
      this.deps.status(session ? 'starting' : 'none');
    }
    if (!session || this.done) return;
    if (!(session.enabledFeatures ?? []).includes('unbounded')) {
      // Fell back (no unbounded on this device): IWSDK already tracks in local-floor.
      this.done = true;
      this.listen(this.deps.getReferenceSpace());
      this.state.ready = true;
      this.report('local-floor (no unbounded)');
      return;
    }
    if (!this.asked) {
      this.asked = true;
      const asker = session;
      session.requestReferenceSpace('local-floor').then(
        (space) => {
          // A late answer to a session that has ended is not this session's floor.
          if (asker !== this.session) return;
          this.floor = space;
          this.state.localFloor = space;
        },
        () => {
          if (asker !== this.session) return;
          this.done = true;
          this.state.ready = true;
          this.deps.status('unbounded (no local-floor to level it)');
        },
      );
      return;
    }
    const base = this.base ?? this.deps.getReferenceSpace();
    if (!this.floor || !base || !frame) return;
    // Where the floor-level origin is, seen from the unbounded space.
    const pose = frame.getPose(this.floor, base);
    if (!pose) return;
    this.listen(base);
    this.deps.setReferenceSpace(this.deps.offset(base, pose.transform));
    this.done = true;
    this.state.ready = true;
    this.report(`unbounded, levelled to the floor (origin was ${pose.transform.position.y.toFixed(2)} m off)`);
  }

  private report(text: string): void {
    this.deps.status(text);
    this.deps.log(`[xr] reference space: ${text}`);
  }
}
