import { Color, createSystem, DirectionalLight, HemisphereLight, Vector3 } from '@iwsdk/core';
import { sceneBrightness } from '../app/workspace-preferences.js';

interface Estimate {
  primaryLightDirection: { x: number; y: number; z: number };
  primaryLightIntensity: { x: number; y: number; z: number };
  sphericalHarmonicsCoefficients: Float32Array;
}
type ProbeSession = { requestLightProbe?: (options?: { reflectionFormat: 'srgba8' }) => Promise<object> };
type ProbeFrame = { getLightEstimate?: (probe: object) => Estimate | null };

/** Probe lifetime is scoped to the session, including a request resolving after exit. */
export class LightProbeState {
  private generation = 0;
  probe?: object;
  async start(session: ProbeSession | null): Promise<void> {
    const generation = ++this.generation;
    this.probe = undefined;
    if (!session?.requestLightProbe) return;
    try {
      const probe = await session.requestLightProbe({ reflectionFormat: 'srgba8' });
      if (generation === this.generation) this.probe = probe;
    } catch {
      /* Unsupported or permission denied: keep authored lighting. */
    }
  }
  end(): void {
    ++this.generation;
    this.probe = undefined;
  }
  estimate(frame: ProbeFrame | null): Estimate | null {
    if (!this.probe || !frame?.getLightEstimate) return null;
    try {
      return frame.getLightEstimate(this.probe);
    } catch {
      return null;
    }
  }
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
/** Independent of WebXR so the damping and fallback can be tested in Node. */
export class AdaptiveLighting {
  private readonly baseKeyColor: Color;
  private readonly baseSky: Color;
  private readonly baseGround: Color;
  private readonly baseKeyIntensity: number;
  private readonly baseFillIntensity: number;
  private readonly basePosition: Vector3;
  private readonly baseDirection = new Vector3();
  private readonly direction = new Vector3();
  private readonly targetDirection = new Vector3();
  private readonly targetPosition = new Vector3();
  private readonly position = new Vector3();
  private readonly keyColor = new Color();
  private readonly sky = new Color();
  private readonly ground = new Color();
  private readonly targetColor = new Color();
  private keyIntensity: number;
  private fillIntensity: number;
  private readonly distance: number;
  constructor(
    private readonly key: DirectionalLight,
    private readonly fill: HemisphereLight,
  ) {
    this.baseKeyColor = key.color.clone();
    this.baseSky = fill.color.clone();
    this.baseGround = fill.groundColor.clone();
    this.keyColor.copy(this.baseKeyColor);
    this.sky.copy(this.baseSky);
    this.ground.copy(this.baseGround);
    this.baseKeyIntensity = this.keyIntensity = key.intensity;
    this.baseFillIntensity = this.fillIntensity = fill.intensity;
    this.basePosition = key.position.clone();
    key.getWorldPosition(this.position);
    key.target.getWorldPosition(this.targetPosition);
    this.baseDirection.subVectors(this.position, this.targetPosition);
    this.distance = Math.max(0.1, this.baseDirection.length());
    if (this.baseDirection.lengthSq() < 1e-6) this.baseDirection.set(0, 1, 0);
    this.baseDirection.normalize();
    this.direction.copy(this.baseDirection);
  }
  update(delta: number, estimate: Estimate | null, brightness: number): void {
    const t = 1 - Math.exp(-Math.max(0, Math.min(delta, 0.25)) * 4);
    let key = this.baseKeyIntensity,
      fill = this.baseFillIntensity;
    this.targetDirection.copy(this.baseDirection);
    const intensity = estimate?.primaryLightIntensity,
      dir = estimate?.primaryLightDirection,
      sh = estimate?.sphericalHarmonicsCoefficients;
    if (intensity && dir && Number.isFinite(intensity.x + intensity.y + intensity.z + dir.x + dir.y + dir.z)) {
      const max = Math.max(0, intensity.x, intensity.y, intensity.z);
      key = clamp(max, 0.15, 1.8);
      this.targetColor.setRGB(
        clamp(intensity.x / Math.max(max, 0.001), 0.25, 1),
        clamp(intensity.y / Math.max(max, 0.001), 0.25, 1),
        clamp(intensity.z / Math.max(max, 0.001), 0.25, 1),
      );
      this.targetDirection.set(dir.x, dir.y, dir.z);
      if (this.targetDirection.lengthSq() < 1e-6) this.targetDirection.copy(this.baseDirection);
      else this.targetDirection.normalize();
    } else this.targetColor.copy(this.baseKeyColor);
    this.keyColor.lerp(this.targetColor, t);
    if (sh && sh.length >= 3 && Number.isFinite(sh[0] + sh[1] + sh[2])) {
      const max = Math.max(0, sh[0], sh[1], sh[2]);
      fill = clamp(max, 0.25, 1.5);
      this.targetColor.setRGB(
        clamp(sh[0] / Math.max(max, 0.001), 0.3, 1),
        clamp(sh[1] / Math.max(max, 0.001), 0.3, 1),
        clamp(sh[2] / Math.max(max, 0.001), 0.3, 1),
      );
      this.sky.lerp(this.targetColor, t);
      this.targetColor.multiplyScalar(0.55);
      this.ground.lerp(this.targetColor, t);
    } else {
      this.sky.lerp(this.baseSky, t);
      this.ground.lerp(this.baseGround, t);
    }
    this.keyIntensity += (key - this.keyIntensity) * t;
    this.fillIntensity += (fill - this.fillIntensity) * t;
    this.direction.lerp(this.targetDirection, t);
    if (this.direction.lengthSq() < 1e-6) this.direction.copy(this.targetDirection);
    this.direction.normalize();
    this.key.target.getWorldPosition(this.targetPosition);
    this.position.copy(this.targetPosition).addScaledVector(this.direction, this.distance);
    if (this.key.parent) this.key.parent.worldToLocal(this.position);
    this.key.position.copy(this.position);
    this.key.color.copy(this.keyColor);
    this.key.intensity = this.keyIntensity * brightness;
    this.fill.color.copy(this.sky);
    this.fill.groundColor.copy(this.ground);
    this.fill.intensity = this.fillIntensity * brightness;
  }
  restore(): void {
    this.key.position.copy(this.basePosition);
    this.key.color.copy(this.baseKeyColor);
    this.key.intensity = this.baseKeyIntensity;
    this.fill.color.copy(this.baseSky);
    this.fill.groundColor.copy(this.baseGround);
    this.fill.intensity = this.baseFillIntensity;
  }
}

export class LightEstimationSystem extends createSystem({}) {
  private readonly probes = new LightProbeState();
  private lighting?: AdaptiveLighting;
  private readonly onStart = () => {
    void this.probes.start(this.world.renderer.xr.getSession() as unknown as ProbeSession | null);
  };
  private readonly onEnd = () => this.probes.end();
  private baseEnvironment = 1;
  init(): void {
    const xr = this.world.renderer.xr;
    this.baseEnvironment = this.world.scene.environmentIntensity;
    xr.addEventListener('sessionstart', this.onStart);
    xr.addEventListener('sessionend', this.onEnd);
    if (xr.getSession()) this.onStart();
    this.findLighting();
    // If LightSystem creates its objects later in the same initialization turn.
    if (!this.lighting) queueMicrotask(() => this.findLighting());
    this.cleanupFuncs.push(() => {
      xr.removeEventListener('sessionstart', this.onStart);
      xr.removeEventListener('sessionend', this.onEnd);
      this.probes.end();
      this.lighting?.restore();
      this.world.scene.environmentIntensity = this.baseEnvironment;
    });
  }
  private findLighting(): void {
    // Scene-authored lights may be materialized by LightSystem after init.
    const key = this.world
      .getSceneEntity('warm-key-light')
      ?.object3D?.getObjectByProperty('isDirectionalLight', true) as DirectionalLight | undefined;
    const fill = this.world.getSceneEntity('fill-light')?.object3D?.getObjectByProperty('isHemisphereLight', true) as
      HemisphereLight | undefined;
    if (key && fill) this.lighting = new AdaptiveLighting(key, fill);
  }
  update(delta: number): void {
    const brightness = sceneBrightness();
    this.lighting?.update(
      delta,
      this.probes.estimate(this.world.renderer.xr.getFrame() as unknown as ProbeFrame | null),
      brightness,
    );
    this.world.scene.environmentIntensity = this.baseEnvironment * brightness;
  }
}
