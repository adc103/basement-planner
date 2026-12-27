/**
 * Keeping the plan's place in the room across visits (a persistent Quest
 * anchor at the plan's origin), as a small state machine with no rendering
 * in it, so its timing can be tested with mocked sessions.
 *
 *  off            not in AR
 *  waiting-floor  in AR, the floor-level reference space isn't ready yet
 *  restoring      the saved anchor is being restored, or has been and hasn't
 *                 reported a usable pose yet (nothing uses room coordinates)
 *  placed         the anchor's pose is applied: the plan is where it was
 *  lost           the saved anchor couldn't be restored or located: the
 *                 handle is kept (it may come back), Realign to room offered
 *  unanchored     placed, but anchors aren't available here (this visit only)
 *
 * Every async step is tied to the epoch it started in (session, plan,
 * reference-space reset): a result from an older epoch is dropped (and an
 * anchor it made, deleted). A saved handle is retained on restore failure; a
 * deliberate replacement releases its previous persistent slot before saving.
 */

export type LockStatus = 'off' | 'waiting-floor' | 'restoring' | 'placed' | 'lost' | 'unanchored';

/** The bits of an XR anchor we use. */
export interface LockAnchor {
  anchorSpace: unknown;
  delete?: () => void;
  requestPersistentHandle?: () => Promise<string>;
}
export interface LockSession {
  restorePersistentAnchor?: (handle: string) => Promise<LockAnchor>;
  deletePersistentAnchor?: (handle: string) => Promise<void>;
  persistentAnchors?: Iterable<string>;
}
export interface LockDeps {
  readHandle(key: string): string | null;
  writeHandle(key: string, handle: string | null): void;
  log(message: string): void;
  say(message: string): void;
  now(): number;
  needsRoomMatch?(): boolean;
  protectedHandles?(): ReadonlySet<string>;
}
/** A pose read from an anchor this frame: the plan transform it gives, or null when not tracked. */
export type PoseReader = (anchor: LockAnchor) => { theta: number; tx: number; tz: number } | null;
/** Make an anchor at the plan's current origin in this frame (null when anchors aren't available). */
export type AnchorMaker = () => Promise<LockAnchor> | null;

/** Waiting this long for a restored anchor's first pose means it can't be located here, ms. */
export const LOCATE_TIMEOUT_MS = 10000;
/** A failed save is tried this many more times, this far apart, ms. */
export const SAVE_RETRIES = 2;
export const SAVE_RETRY_MS = 2000;

export class RoomLock {
  status: LockStatus = 'off';
  /** Why it is lost, for the start card. */
  reason = '';
  /** How many times a saved anchor has placed the plan (restored, not placed by hand). */
  restores = 0;
  private epoch = 0;
  private session: LockSession | null = null;
  private key = '';
  private floorReady = false;
  private anchor: LockAnchor | null = null;
  private restoringSince = 0;
  private wantCreate = false;
  /** The save in flight in this epoch (a save from an older epoch doesn't count). */
  private saveToken: object | null = null;
  /** A failed save waiting to be tried again (in this epoch). */
  private retry: { at: number; done: string | null; attempt: number } | null = null;
  private get saving(): boolean {
    return this.saveToken !== null;
  }

  constructor(private deps: LockDeps) {}

  /** A new AR session: nothing is known about where the plan is until its floor space and anchor say so. */
  sessionStarted(session: LockSession): void {
    this.epoch++;
    this.session = session;
    this.dropAnchor();
    this.floorReady = false;
    this.status = 'waiting-floor';
    this.reason = '';
  }

  sessionEnded(): void {
    this.epoch++;
    this.session = null;
    this.dropAnchor();
    this.floorReady = false;
    this.status = 'off';
  }

  /** Which plan is open (its anchor is its own). */
  planChanged(key: string): void {
    if (key === this.key) return;
    this.key = key;
    if (!this.session) return;
    this.epoch++;
    this.dropAnchor();
    this.status = this.floorReady ? 'restoring' : 'waiting-floor';
    if (this.floorReady) this.begin();
  }

  /** The session's floor-level reference space is in place (or was reset and is in place again). */
  floorSpaceReady(): void {
    if (!this.session) return;
    if (!this.floorReady) this.deps.log('floor space ready');
    this.floorReady = true;
    if (this.status === 'waiting-floor') this.begin();
  }

  /**
   * Tracking moved the reference space (a reset): the anchor stays valid, but
   * hold everything until it reports a pose in the new space.
   */
  referenceReset(): void {
    if (!this.session) return;
    this.epoch++;
    this.deps.log('reference space reset');
    this.floorReady = false;
    if (this.anchor) {
      this.status = 'waiting-floor';
    } else if (this.status !== 'lost' && this.status !== 'unanchored') {
      this.status = 'waiting-floor';
    }
  }

  private begin(): void {
    const handle = this.deps.readHandle(this.key);
    if (this.anchor) {
      // After a reset: the anchor we had, waiting for its pose in the new space.
      this.status = 'restoring';
      this.restoringSince = this.deps.now();
      return;
    }
    if (!handle && this.deps.needsRoomMatch?.()) {
      this.status='lost';
      this.reason='Checking the saved room against Space Setup.';
      return;
    }
    if (!handle) {
      // First visit with this plan on this headset (or a new plan): there is
      // no earlier place to restore, so it is placed where it is now, and
      // anchored there in the background.
      this.status = 'placed';
      this.wantCreate = true;
      return;
    }
    if (!this.session?.restorePersistentAnchor) {
      this.status = 'lost';
      this.reason = 'This browser cannot restore saved room positions.';
      return;
    }
    this.status = 'restoring';
    this.restoringSince = this.deps.now();
    const epoch = this.epoch;
    this.session
      .restorePersistentAnchor(handle)
      .then((anchor) => {
        if (epoch !== this.epoch) {
          // Finished after the session, plan or space changed: not ours any more.
          anchor.delete?.();
          this.deps.log('dropped a restore from an earlier session');
          return;
        }
        this.anchor = anchor;
        this.restoringSince = this.deps.now();
        this.deps.log('anchor restored, waiting for its first pose');
      })
      .catch((err: unknown) => {
        if (epoch !== this.epoch) return;
        // Keep the handle: it may be found next time (or after you walk around).
        this.status = 'lost';
        this.reason = `The saved room position was not found (${err instanceof Error ? err.message : String(err)}).`;
        this.deps.log(`anchor restore failed: ${this.reason}`);
      });
  }

  /**
   * Each frame in AR: apply the anchor's pose (the first usable one places
   * the plan), make the first anchor if this plan has none, and give up
   * locating after a while. Returns the transform to use, or null to leave it.
   */
  frame(read: PoseReader, make: AnchorMaker): { theta: number; tx: number; tz: number } | null {
    if (!this.session || !this.floorReady) return null;
    if (this.retry && !this.saving && this.deps.now() >= this.retry.at) {
      const r = this.retry;
      this.retry = null;
      void this.save(make, r.done, 'placed', r.attempt);
      return null;
    }
    if (this.wantCreate && !this.saving) {
      this.wantCreate = false;
      void this.save(make, null, 'placed');
      return null;
    }
    if (!this.anchor) {
      if (this.status === 'restoring' && !this.saving && this.deps.now() - this.restoringSince > LOCATE_TIMEOUT_MS) this.giveUp();
      return null;
    }
    const pose = read(this.anchor);
    if (!pose) {
      if (this.status === 'restoring' && this.deps.now() - this.restoringSince > LOCATE_TIMEOUT_MS) this.giveUp();
      return null;
    }
    if (this.status === 'restoring' || this.status === 'lost') {
      this.restores++;
      this.status = 'placed';
      this.reason = '';
      this.deps.log(`anchor first pose: ${pose.tx.toFixed(3)}, ${pose.tz.toFixed(3)} m, ${((pose.theta * 180) / Math.PI).toFixed(1)} deg`);
      this.deps.say('Plan back in place.');
    }
    return pose;
  }

  private giveUp(): void {
    this.status = 'lost';
    this.reason = 'The saved room position could not be located here.';
    this.deps.log('anchor not located in time');
  }

  /**
   * Anchor the plan where it is now (after Align or Realign, or the first
   * time), releasing the previous persistent slot before requesting its replacement.
   */
  async save(make: AnchorMaker, done: string | null, after: 'placed' = 'placed', attempt = 0): Promise<boolean> {
    if (attempt === 0) this.retry = null;
    this.wantCreate = false;
    const epoch = this.epoch;
    let pending: Promise<LockAnchor> | null;
    try {
      pending = make();
    } catch (err) {
      // createAnchor can throw outright (e.g. an inactive frame): same as a rejection.
      pending = Promise.reject(err);
    }
    if (!pending) {
      this.status = 'unanchored';
      this.deps.log('anchors not available: placement kept for this visit only');
      return false;
    }
    const token = {};
    this.saveToken = token;
    const session = this.session;
    let old: string | null = null;
    let handle: string | undefined;
    let made:LockAnchor|undefined;
    try {
      const anchor = made = await pending;
      if(epoch!==this.epoch||this.saveToken!==token){anchor.delete?.();return false;}
      old=this.deps.readHandle(this.key);
      const remove=async (id:string):Promise<boolean>=>{
        if(!session?.deletePersistentAnchor)return false;
        try{await session.deletePersistentAnchor(id);return true;}catch{return false;}
      };
      let oldReleased=false;
      if(anchor.requestPersistentHandle){
        // The new slot first: the old one stays saved until its replacement exists.
        try{handle=await anchor.requestPersistentHandle();}
        catch(err){
          if(!(err&&typeof err==='object'&&'name' in err&&err.name==='InvalidStateError'))throw err;
          // Out of persistent slots: release the one being replaced, then stale ones, and try once more.
          if(epoch!==this.epoch||this.saveToken!==token){anchor.delete?.();return false;}
          if(old&&await remove(old)){
            oldReleased=true;
            if(this.deps.readHandle(this.key)===old)this.deps.writeHandle(this.key,null);
          }
          const protectedIds=this.deps.protectedHandles?.()??new Set<string>();
          for(const id of session?.persistentAnchors??[]){
            if(epoch!==this.epoch||this.saveToken!==token){anchor.delete?.();return false;}
            if(id!==old&&!protectedIds.has(id))await remove(id);
          }
          if(epoch!==this.epoch||this.saveToken!==token){anchor.delete?.();return false;}
          handle=await anchor.requestPersistentHandle();
        }
      }
      if (epoch !== this.epoch||this.saveToken!==token) {
        anchor.delete?.();
        if(handle)await remove(handle);
        return false;
      }
      // Everything about the active lock is settled here, synchronously, before
      // any further await: leaving AR during the cleanup below can't undo it.
      if (handle) this.deps.writeHandle(this.key, handle);
      this.anchor?.delete?.();
      this.anchor = anchor;
      this.status = handle ? after : 'unanchored';
      this.restoringSince = this.deps.now();
      if (done) this.deps.say(done);
      this.deps.log(handle ? 'room position saved' : 'anchor made but not saved: placement kept for this visit only');
      // Now that the replacement is saved, free the old persistent slot.
      if (handle && old && old !== handle && !oldReleased) await remove(old);
    } catch (err) {
      made?.delete?.();
      const why = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      // Always in the debug report, whatever happens next.
      this.deps.log(`room position save failed (try ${attempt + 1}): ${why}`);
      if (epoch === this.epoch && this.saveToken === token) {
        if (attempt < SAVE_RETRIES && !(err&&typeof err==='object'&&'name' in err&&err.name==='InvalidStateError')) {
          // Often transient on a headset (tracking still settling just after entering): try again shortly.
          this.retry = { at: this.deps.now() + SAVE_RETRY_MS, done, attempt: attempt + 1 };
        } else {
          this.deps.say(`Could not save the room position: ${why}. The plan stays put this visit, but won't be restored next time.`);
          this.reason = why;
        }
        // A live old anchor (if any) stays; a deleted persistent handle is not restored.
        if (!this.anchor) this.status = 'unanchored';
      }
      return false;
    } finally {
      if (this.saveToken === token) this.saveToken = null;
    }
    return true;
  }

  /** You placed the plan by hand (Align or Realign): it is placed now, whatever happened to the anchor. */
  placedByHand(): void {
    if (!this.session) return;
    // A restore still in flight would pull the plan back when it lands, and so
    // would the old anchor: a new epoch drops both (the saved handle stays
    // until the replacement is saved).
    this.epoch++;
    this.dropAnchor();
    this.status = 'placed';
    this.reason = '';
  }

  /** Room coordinates can be trusted (show and edit the plan, import, sync). */
  get ready(): boolean {
    return this.status === 'placed' || this.status === 'unanchored' || this.status === 'off';
  }

  private dropAnchor(): void {
    this.saveToken = null;
    this.retry = null;
    this.anchor?.delete?.();
    this.anchor = null;
    this.wantCreate = false;
    this.restoringSince = 0;
  }
}
