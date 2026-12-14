import { RENDER_ORDER } from '../plan/surface-style.js';
import {
  BufferAttribute,
  BufferGeometry,
  Euler,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  VideoTexture,
  SRGBColorSpace,
  Vector3,
  type Object3D,
} from '@iwsdk/core';
import { OneEuroFilter } from './one-euro.js';

export const VIEWFINDER_WIDTH = 0.24;
export const VIEWFINDER_HEIGHT = (VIEWFINDER_WIDTH * 9) / 16;
export const VIEWFINDER_DISTANCE = 0.55;
const BORDER = 0.002;
const MAX_PITCH = Math.PI / 3;

/** Fit the entire camera frame inside the fixed 16:9 monitor without cropping. */
export function viewfinderSize(videoWidth: number, videoHeight: number) {
  const aspect =
    videoWidth > 0 && videoHeight > 0 && Number.isFinite(videoWidth / videoHeight) ? videoWidth / videoHeight : 16 / 9;
  const width = Math.min(VIEWFINDER_WIDTH - 2 * BORDER, (VIEWFINDER_HEIGHT - 2 * BORDER) * aspect);
  return { width, height: width / aspect, aspect };
}

/** Compact hand-held monitor. Camera capture and head-gaze remain independent. */
export class CameraViewfinder {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly headPosition = new Vector3();
  private readonly headRotation = new Quaternion();
  private readonly headEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly target = new Vector3();
  private readonly direction = new Vector3();
  private readonly angles = new Euler(0, 0, 0, 'YXZ');
  private readonly x = new OneEuroFilter(2.5, 6.5);
  private readonly y = new OneEuroFilter(2.5, 6.5);
  private readonly z = new OneEuroFilter(2.5, 6.5);
  private readonly yaw = new OneEuroFilter(3, 3);
  private readonly pitch = new OneEuroFilter(3, 3);
  private lastYaw = 0;
  private active = false;
  private usedGrip = false;
  private readonly videoMesh = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ depthTest: false, depthWrite: false, toneMapped: false, transparent: true }),
  );
  private texture?: VideoTexture;
  private video?: HTMLVideoElement;
  private width = 0;
  private height = 0;

  constructor() {
    const vertices: number[] = [];
    const rect = (x: number, y: number, w: number, h: number) => {
      vertices.push(x, y, 0, x + w, y, 0, x + w, y + h, 0, x, y, 0, x + w, y + h, 0, x, y + h, 0);
    };
    const x = VIEWFINDER_WIDTH / 2,
      y = VIEWFINDER_HEIGHT / 2;
    rect(-x, -y, 2 * x, BORDER);
    rect(-x, y - BORDER, 2 * x, BORDER);
    rect(-x, -y + BORDER, BORDER, 2 * y - 2 * BORDER);
    rect(x - BORDER, -y + BORDER, BORDER, 2 * y - 2 * BORDER);
    rect(-0.006, -0.0005, 0.012, 0.001);
    rect(-0.0005, -0.006, 0.001, 0.012);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    this.mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({
        color: 0xa9f8e5,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.85,
        toneMapped: false,
      }),
    );
    this.mesh.name = 'AI camera viewfinder';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.cameraViewfinder;
    this.mesh.visible = false;
    this.videoMesh.name = 'AI live full camera frame';
    this.videoMesh.position.z = -0.001;
    this.videoMesh.renderOrder = RENDER_ORDER.cameraViewfinder - 1;
    this.videoMesh.frustumCulled = false;
    this.videoMesh.visible = false;
    this.mesh.add(this.videoMesh);
    this.resize(16, 9);
  }

  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    // This runs only when video metadata changes, never for ordinary frames.
    const aspect = width > 0 && height > 0 && Number.isFinite(width / height) ? width / height : 16 / 9;
    const w = Math.min(VIEWFINDER_WIDTH - 2 * BORDER, (VIEWFINDER_HEIGHT - 2 * BORDER) * aspect);
    this.videoMesh.scale.set(w, w / aspect, 1);
  }
  setVideo(video?: HTMLVideoElement): void {
    this.texture?.dispose();
    this.texture = undefined;
    this.video = video;
    if (video) {
      const texture = new VideoTexture(video);
      texture.colorSpace = SRGBColorSpace;
      this.texture = texture;
    }
    this.videoMesh.material.map = this.texture ?? null;
    this.videoMesh.material.needsUpdate = true;
    this.videoMesh.visible = !!video;
    this.resize(video?.videoWidth ?? 16, video?.videoHeight ?? 9);
  }
  update(head: Object3D, visible: boolean, flash: boolean, grip?: Object3D, delta = 1 / 72): void {
    this.mesh.visible = visible;
    if (!visible) {
      this.active = false;
      return;
    }
    if (this.video && (this.video.videoWidth !== this.width || this.video.videoHeight !== this.height))
      this.resize(this.video.videoWidth, this.video.videoHeight);
    head.getWorldPosition(this.headPosition);
    let tracked = false;
    if (grip) {
      grip.getWorldPosition(this.target);
      tracked = Number.isFinite(this.target.lengthSq()) && this.target.distanceToSquared(this.headPosition) > 0.08 ** 2;
    }
    if (tracked) this.target.y += 0.1;
    else {
      head.getWorldQuaternion(this.headRotation);
      this.headEuler.setFromQuaternion(this.headRotation, 'YXZ');
      // Yaw only: fallback stays below and to the right, even with head roll.
      const yaw = this.headEuler.y;
      this.target
        .set(
          0.23 * Math.cos(yaw) - VIEWFINDER_DISTANCE * Math.sin(yaw),
          -0.27,
          -0.23 * Math.sin(yaw) - VIEWFINDER_DISTANCE * Math.cos(yaw),
        )
        .add(this.headPosition);
    }
    const reset = !this.active || tracked !== this.usedGrip || this.target.distanceToSquared(this.mesh.position) > 0.25;
    this.active = true;
    this.usedGrip = tracked;
    const p = this.mesh.position;
    p.set(
      reset ? this.x.reset(this.target.x) : this.x.update(this.target.x, delta),
      reset ? this.y.reset(this.target.y) : this.y.update(this.target.y, delta),
      reset ? this.z.reset(this.target.z) : this.z.update(this.target.z, delta),
    );
    this.direction.subVectors(this.headPosition, p);
    let yaw = Math.atan2(this.direction.x, this.direction.z);
    if (!reset) yaw = this.lastYaw + Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw));
    this.lastYaw = yaw;
    const pitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, Math.atan2(-this.direction.y, Math.hypot(this.direction.x, this.direction.z))),
    );
    this.angles.set(
      reset ? this.pitch.reset(pitch) : this.pitch.update(pitch, delta),
      reset ? this.yaw.reset(yaw) : this.yaw.update(yaw, delta),
      0,
    );
    this.mesh.quaternion.setFromEuler(this.angles);
    this.mesh.material.color.setHex(flash ? 0xffffff : 0xa9f8e5);
    this.mesh.material.opacity = flash ? 1 : 0.85;
  }

  dispose(): void {
    this.setVideo(undefined);
    this.videoMesh.removeFromParent();
    this.videoMesh.geometry.dispose();
    this.videoMesh.material.dispose();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
