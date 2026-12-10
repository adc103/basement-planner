import { RENDER_ORDER } from '../plan/surface-style.js';
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, Vector3, type Object3D } from '@iwsdk/core';

/** Only a thin frame and center dot; nothing blocks the actual camera view. */
export class CameraViewfinder {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly offset = new Vector3();
  constructor() {
    const vertices: number[] = [];
    const rect = (x: number, y: number, w: number, h: number) => {
      vertices.push(x,y,0,x+w,y,0,x+w,y+h,0,x,y,0,x+w,y+h,0,x,y+h,0);
    };
    const x = .32, y = .20, arm = .065, thickness = .003;
    for (const sx of [-1,1]) for (const sy of [-1,1]) {
      rect(sx < 0 ? -x : x-arm, sy < 0 ? -y : y-thickness, arm, thickness);
      rect(sx < 0 ? -x : x-thickness, sy < 0 ? -y : y-arm, thickness, arm);
    }
    const r = .003;
    for (let i = 0; i < 16; i++) {
      const a = i*Math.PI/8, b = (i+1)*Math.PI/8;
      vertices.push(0,0,0, r*Math.cos(a),r*Math.sin(a),0, r*Math.cos(b),r*Math.sin(b),0);
    }
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    this.mesh = new Mesh(geometry, new MeshBasicMaterial({ color: 0xa9f8e5, depthTest: false, depthWrite: false, transparent:true, opacity:.85 }));
    this.mesh.name = 'AI camera viewfinder';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.cameraViewfinder;
    this.mesh.visible = false;
  }

  update(head: Object3D, visible: boolean, flash: boolean): void {
    this.mesh.visible = visible;
    if (!visible) return;
    head.getWorldQuaternion(this.mesh.quaternion);
    head.getWorldPosition(this.mesh.position);
    this.mesh.position.add(this.offset.set(0,0,-.85).applyQuaternion(this.mesh.quaternion));
    this.mesh.material.color.setHex(flash ? 0xffffff : 0xa9f8e5);
    this.mesh.material.opacity = flash ? 1 : .85;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
