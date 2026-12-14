import { createSystem, Quaternion, Vector3 } from '@iwsdk/core';
import { statusBus } from '../app/status-bus.js';

export type FeedbackKind = 'tap' | 'hover' | 'snap' | 'detent' | 'flush' | 'commit' | 'delete' | 'shutter' | 'error';
type Hand = 'left' | 'right';
type WorldPosition = { x: number; y: number; z: number };
type Edge = string | number | boolean | null;
type HapticPad = {
  hapticActuators?: readonly { pulse(intensity: number, duration: number): Promise<unknown> | void }[];
  vibrationActuator?: {
    playEffect(
      type: string,
      params: { duration: number; strongMagnitude: number; weakMagnitude: number },
    ): Promise<unknown> | void;
  };
};
const patterns: Record<FeedbackKind, readonly [number, number, number, number]> = {
  tap: [0.4, 18, 1050, 3],
  hover: [0.35, 18, 950, 3],
  snap: [0.55, 25, 1250, 5],
  detent: [0.45, 22, 1050, 4],
  flush: [0.75, 35, 145, 10],
  commit: [0.65, 30, 210, 9],
  delete: [0.65, 30, 310, 8],
  shutter: [0.55, 22, 1800, 7],
  error: [0.85, 40, 380, 10],
};
const KEY = 'bp:sound-effects';
const swallow = () => {};
export class SpatialFeedback {
  private session: XRSession | null = null;
  private audio?: AudioContext;
  private readonly playing = new Set<() => void>();
  private last = { left: -Infinity, right: -Infinity };
  private readonly edges: Record<Hand, Partial<Record<FeedbackKind, Edge>>> = { left: {}, right: {} };
  soundEffects = true;
  haptics = true;
  constructor(private readonly clock: () => number = () => performance.now()) {
    try {
      this.soundEffects = localStorage.getItem(KEY) !== 'false';
      this.haptics = localStorage.getItem('bp:haptics') !== 'false';
    } catch {}
  }
  attach(session: XRSession | null): void {
    this.session = session;
    this.last.left = this.last.right = -Infinity;
    for (const kind in patterns) {
      this.edges.left[kind as FeedbackKind] = null;
      this.edges.right[kind as FeedbackKind] = null;
    }
  }
  setSoundEffects(enabled: boolean): void {
    this.soundEffects = enabled;
    try {
      localStorage.setItem(KEY, String(enabled));
    } catch {}
    if (!enabled) void this.audio?.suspend().catch(swallow);
  }
  setHaptics(enabled: boolean): void {
    this.haptics = enabled;
    try {
      localStorage.setItem('bp:haptics', String(enabled));
    } catch {}
  }
  /** Invoke from trusted input events; never create an audio context per frame. */
  unlock = (): void => {
    if (!this.soundEffects || typeof AudioContext === 'undefined') return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state === 'suspended') void this.audio.resume().catch(swallow);
    } catch {}
  };
  /** Web Audio uses the same world axes as the headset (forward is -Z). */
  listener(position: WorldPosition, forward: WorldPosition, up: WorldPosition): void {
    const listener = this.audio?.listener;
    if (!listener) return;
    try {
      if (listener.positionX) {
        listener.positionX.value = position.x;
        listener.positionY.value = position.y;
        listener.positionZ.value = position.z;
        listener.forwardX.value = forward.x;
        listener.forwardY.value = forward.y;
        listener.forwardZ.value = forward.z;
        listener.upX.value = up.x;
        listener.upY.value = up.y;
        listener.upZ.value = up.z;
      } else {
        listener.setPosition(position.x, position.y, position.z);
        listener.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      }
    } catch {
      /* optional audio on older runtimes */
    }
  }
  edge(kind: FeedbackKind, target: Edge, hand: Hand = 'right', worldPos?: WorldPosition): void {
    if (this.edges[hand][kind] === target) return;
    this.edges[hand][kind] = target;
    if (target !== null && target !== false && target !== '') this.emit(kind, hand, worldPos);
  }
  emit(kind: FeedbackKind, hand: Hand = 'right', worldPos?: WorldPosition): void {
    const now = this.clock();
    if (now - this.last[hand] < 45) return;
    this.last[hand] = now;
    const [strength, duration, hz, ms] = patterns[kind];
    try {
      const sources = this.session?.inputSources;
      if (this.haptics && sources)
        for (const source of sources) {
          if (source.handedness !== hand) continue;
          const pad = source.gamepad as HapticPad | undefined;
          const actuator = pad?.hapticActuators?.[0];
          if (actuator) void Promise.resolve(actuator.pulse(strength, duration)).catch(swallow);
          else if (pad?.vibrationActuator)
            void Promise.resolve(
              pad.vibrationActuator.playEffect('dual-rumble', {
                duration,
                strongMagnitude: strength,
                weakMagnitude: strength * 0.5,
              }),
            ).catch(swallow);
          break;
        }
    } catch {}
    if (!this.soundEffects || this.audio?.state !== 'running') return;
    this.tick(hz, ms, 0, worldPos);
    if (kind === 'error') this.tick(hz * 0.82, ms, 0.028, worldPos);
  }
  private tick(hz: number, ms: number, delay: number, position?: WorldPosition): void {
    const audio = this.audio!;
    try {
      const osc = audio.createOscillator(),
        gain = audio.createGain(),
        filter = audio.createBiquadFilter();
      const start = audio.currentTime + delay,
        end = start + ms / 1000;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(hz, start);
      filter.type = 'lowpass';
      filter.frequency.value = 2200;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.035, start + 0.001);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      let panner: PannerNode | undefined;
      if (position && Number.isFinite(position.x + position.y + position.z)) {
        try {
          panner = audio.createPanner();
          panner.panningModel = 'HRTF';
          panner.distanceModel = 'inverse';
          panner.refDistance = 0.7;
          panner.rolloffFactor = 0.7;
          if (panner.positionX) {
            panner.positionX.value = position.x;
            panner.positionY.value = position.y;
            panner.positionZ.value = position.z;
          } else panner.setPosition(position.x, position.y, position.z);
          panner.connect(audio.destination);
        } catch {
          panner?.disconnect();
          panner = undefined;
        }
      }
      const cleanup = () => {
        this.playing.delete(cleanup);
        osc.onended = null;
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
        panner?.disconnect();
      };
      this.playing.add(cleanup);
      osc.onended = cleanup;
      try {
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(panner ?? audio.destination);
        osc.start(start);
        osc.stop(end);
      } catch {
        cleanup();
      }
    } catch {}
  }
  dispose(): void {
    this.attach(null);
    for (const cleanup of this.playing) cleanup();
    const audio = this.audio;
    this.audio = undefined;
    if (audio) void audio.close().catch(swallow);
  }
}
export const feedback = new SpatialFeedback();

export class FeedbackSystem extends createSystem({}) {
  private readonly position = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly forward = new Vector3();
  private readonly up = new Vector3();

  update(): void {
    if (!this.world.renderer.xr.getSession()) return;
    this.player.head.getWorldPosition(this.position);
    this.player.head.getWorldQuaternion(this.rotation);
    this.forward.set(0, 0, -1).applyQuaternion(this.rotation);
    this.up.set(0, 1, 0).applyQuaternion(this.rotation);
    feedback.listener(this.position, this.forward, this.up);
  }

  init(): void {
    const xr = this.world.renderer.xr;
    let session: XRSession | null = null;
    const end = () => {
      session?.removeEventListener('selectstart', feedback.unlock);
      session?.removeEventListener('squeezestart', feedback.unlock);
      session = null;
      feedback.dispose();
      statusBus.reset();
    };
    const start = () => {
      // Do not close the context unlocked by the Enter AR DOM gesture.
      session?.removeEventListener('selectstart', feedback.unlock);
      session?.removeEventListener('squeezestart', feedback.unlock);
      session = xr.getSession();
      feedback.attach(session);
      session?.addEventListener('selectstart', feedback.unlock);
      session?.addEventListener('squeezestart', feedback.unlock);
    };
    xr.addEventListener('sessionstart', start);
    xr.addEventListener('sessionend', end);
    document.addEventListener('pointerdown', feedback.unlock);
    document.addEventListener('click', feedback.unlock);
    this.cleanupFuncs.push(() => {
      xr.removeEventListener('sessionstart', start);
      xr.removeEventListener('sessionend', end);
      document.removeEventListener('pointerdown', feedback.unlock);
      document.removeEventListener('click', feedback.unlock);
      end();
    });
    if (xr.getSession()) start();
  }
}
