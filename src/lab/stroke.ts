/**
 * Lines drawn on a wall and the beam from the hand, as shaders on one flat shape each: moving one only changes its
 * place and a few numbers, never its geometry. Lines have round dashes and a soft dark edge, to show on white walls.
 */
import { Color, CylinderGeometry, DoubleSide, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from '@iwsdk/core';

const FLAT = new PlaneGeometry(1, 1);
const ROD = new CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2);
const X = new Vector3(), Y = new Vector3(), Z = new Vector3(), M = new Matrix4();

export class Stroke {
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  constructor(color: number, order: number) {
    this.mesh = new Mesh(FLAT, new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false,
      uniforms: {
        color: { value: new Color(color) }, opacity: { value: 1 }, len: { value: 1 }, half_: { value: 0.004 },
        dash: { value: 0 }, gap: { value: 0 }, shift: { value: 0 }, fadeA: { value: 0 }, fadeB: { value: 0 },
      },
      vertexShader: `uniform float len, half_; varying vec2 p;
        void main() { p = vec2((position.x + .5) * (len + 6. * half_) - 3. * half_, position.y * 6. * half_);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: `uniform vec3 color; uniform float opacity, len, half_, dash, gap, shift, fadeA, fadeB; varying vec2 p;
        void main() {
          float x = clamp(p.x, half_, max(half_, len - half_)), aa = max(fwidth(p.x), fwidth(p.y)) * .75;
          float over = p.x - x;
          if (dash > 0.) { float q = abs(mod(p.x - shift, dash + gap) - dash * .5); over = max(abs(over), max(0., q - dash * .5 + half_)); }
          float d = length(vec2(over, p.y)) - half_;
          float line = 1. - smoothstep(-aa, aa, d), edge = .38 * (1. - smoothstep(0., half_ * 1.8, d));
          float fade = (fadeA > 0. ? smoothstep(0., fadeA, p.x) : 1.) * (fadeB > 0. ? smoothstep(0., fadeB, len - p.x) : 1.);
          float a = max(line, edge);
          if (a * fade * opacity < .004) discard;
          gl_FragColor = vec4(color * line / max(a, .001), a * fade * opacity);
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.renderOrder = order; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.visible = false;
  }

  set(name: 'opacity' | 'dash' | 'gap' | 'shift' | 'fadeA' | 'fadeB', v: number): this { this.mesh.material.uniforms[name]!.value = v; return this; }
  color(hex: number): this { (this.mesh.material.uniforms.color!.value as Color).setHex(hex); return this; }

  /** From a to b, lying flat on a wall that faces n; `half` is half its width. */
  place(a: Vector3, b: Vector3, n: Vector3, half: number): this {
    const len = X.subVectors(b, a).length(), show = len > 0.004 && (this.mesh.material.uniforms.opacity!.value as number) > 0.01;
    this.mesh.visible = show;
    if (!show) return this;
    X.divideScalar(len); Y.crossVectors(n, X).normalize(); Z.crossVectors(X, Y);
    M.makeBasis(X.multiplyScalar(len + 6 * half), Y.multiplyScalar(6 * half), Z).setPosition((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    this.mesh.matrix.copy(M);
    this.mesh.matrixWorldNeedsUpdate = true;
    this.mesh.material.uniforms.len!.value = len; this.mesh.material.uniforms.half_!.value = half;
    return this;
  }

  hide(): void { this.mesh.visible = false; }
  dispose(): void { this.mesh.removeFromParent(); this.mesh.material.dispose(); }
}

/** The pointing beam: clear of the hand, bright near it and thinner toward what it lands on. */
export class Beam {
  readonly mesh: Mesh<CylinderGeometry, ShaderMaterial>;
  constructor(order: number) {
    this.mesh = new Mesh(ROD, new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { color: { value: new Color(0xffffff) }, opacity: { value: 1 }, len: { value: 1 } },
      vertexShader: `uniform float len; varying float m;
        void main() { float k = -position.z; m = k * len; vec3 q = vec3(position.xy * mix(.0016, .0016 + .0007 * len, k), -m);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(q, 1.); }`,
      fragmentShader: `uniform vec3 color; uniform float opacity, len; varying float m;
        void main() { gl_FragColor = vec4(color, opacity * smoothstep(.03, .16, m) * mix(.95, .5, m / len));
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.renderOrder = order; this.mesh.frustumCulled = false; this.mesh.visible = false;
  }
  show(len: number, opacity: number, color: number): void {
    const u = this.mesh.material.uniforms;
    this.mesh.visible = opacity > 0.01;
    u.len!.value = len; u.opacity!.value = opacity; (u.color!.value as Color).setHex(color);
  }
}
