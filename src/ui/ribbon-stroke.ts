import { BufferAttribute, BufferGeometry, Vector3 } from '@iwsdk/core';

const SIDES = 12;
const COS = Array.from({ length: SIDES }, (_, i) => Math.cos(i * 2 * Math.PI / SIDES));
const SIN = Array.from({ length: SIDES }, (_, i) => Math.sin(i * 2 * Math.PI / SIDES));

/** Reusable triangle writer. A supplied normal makes a surface ribbon; otherwise
 * each segment is a round tube with overlapping round joins and capped ends. */
export class RibbonStroke {
  readonly positions: Float32Array;
  readonly geometry: BufferGeometry;
  private cursor = 0;
  private readonly u = new Vector3();
  private readonly v = new Vector3();
  private readonly axis = new Vector3();
  private readonly a = new Vector3();
  private readonly b = new Vector3();
  private readonly c = new Vector3();
  private readonly d = new Vector3();

  constructor(maxPoints: number) {
    this.positions = new Float32Array(maxPoints * SIDES * 18 * 2);
    this.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(this.positions, 3));
    this.geometry.setDrawRange(0, 0);
  }

  reset(): void { this.cursor = 0; }

  private vertex(p: Vector3): void {
    this.positions[this.cursor++] = p.x;
    this.positions[this.cursor++] = p.y;
    this.positions[this.cursor++] = p.z;
  }

  private round(out: Vector3, p: Vector3, i: number, radius: number): Vector3 {
    return out.copy(p).addScaledVector(this.u, COS[i % SIDES]! * radius).addScaledVector(this.v, SIN[i % SIDES]! * radius);
  }

  private basis(normal: Vector3): void {
    this.u.set(Math.abs(normal.y) < 0.9 ? 0 : 1, Math.abs(normal.y) < 0.9 ? 1 : 0, 0).cross(normal).normalize();
    this.v.crossVectors(normal, this.u).normalize();
  }

  append(points: readonly Vector3[], radius: number, closed = false, normal?: Vector3): void {
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[i + 1] ?? (closed ? points[0] : undefined);
      if (!normal && b) {
        this.axis.subVectors(b, a).normalize();
        if (this.axis.lengthSq() === 0) continue;
        this.basis(this.axis);
        for (let j = 0; j < SIDES; j++) {
          this.round(this.a, a, j, radius); this.round(this.b, a, j+1, radius);
          this.round(this.c, b, j, radius); this.round(this.d, b, j+1, radius);
          this.vertex(this.a); this.vertex(this.b); this.vertex(this.c);
          this.vertex(this.b); this.vertex(this.d); this.vertex(this.c);
          this.vertex(a); this.vertex(this.b); this.vertex(this.a);
          this.vertex(b); this.vertex(this.c); this.vertex(this.d);
        }
      } else if (normal) {
        if (b) {
          this.axis.subVectors(b, a).cross(normal).normalize().multiplyScalar(radius);
          this.a.copy(a).add(this.axis); this.b.copy(a).sub(this.axis);
          this.c.copy(b).add(this.axis); this.d.copy(b).sub(this.axis);
          this.vertex(this.a); this.vertex(this.b); this.vertex(this.c);
          this.vertex(this.b); this.vertex(this.d); this.vertex(this.c);
        }
        this.basis(normal);
        for (let j = 0; j < SIDES; j++) {
          this.vertex(a); this.vertex(this.round(this.a, a, j, radius)); this.vertex(this.round(this.b, a, j+1, radius));
        }
      }
    }
  }

  finish(): void {
    this.geometry.setDrawRange(0, this.cursor / 3);
    this.geometry.getAttribute('position').needsUpdate = true;
  }
  /** Reveal from the last point, keeping each capped tube segment intact.
   * Only for round strokes. The vertex buffer stays unchanged. */
  revealFromEnd(progress: number): void {
    const total = this.cursor / 3;
    const segment = SIDES * 12;
    const count = Math.min(total, Math.ceil(Math.max(0, progress) * total / segment) * segment);
    this.geometry.setDrawRange(total - count, count);
  }
  copyPositions(): Float32Array { return this.positions.slice(0, this.cursor); }
  dispose(): void { this.geometry.dispose(); }
}
