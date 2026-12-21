import type { Plan, Wall } from './plan.js';
import { wallEnds } from './ops.js';
import { FurnitureGuides } from './furniture-guides.js';

/** Offset along the selected wall and elevation above the floor in inches.
 * Both the preview and the drag use the same local coordinate system. */
export class WallMount {
  readonly guides: FurnitureGuides;
  readonly length: number;
  private readonly origin: { x: number; y: number };
  readonly dx: number;
  readonly dy: number;
  readonly x: number;
  readonly y: number;
  readonly pose = { x: 0, y: 0, yaw: 0 };
  readonly size: { width: number; depth: number };
  readonly outline: number[] = [];
  warning = '';
  private readonly blockers: { x: number; y: number; w: number; h: number; label: string }[] = [];

  constructor(readonly plan: Plan, readonly wall: Wall, readonly side: 1 | -1,
    readonly width: number, readonly height: number, depth: number, readonly preset = '', ignoreId = '', hideRemoved = false) {
    const { a, b } = wallEnds(plan, wall);
    this.origin = a;
    this.length = Math.hypot(b.x - a.x, b.y - a.y);
    this.dx = (b.x - a.x) / this.length;
    this.dy = (b.y - a.y) / this.length;
    const front = side * (wall.thickness / 2 + depth + .15);
    this.x = a.x - this.dy * front;
    this.y = a.y + this.dx * front;
    this.size = { width, depth: height };
    this.guides = new FurnitureGuides(plan, ignoreId, hideRemoved, { wallId: wall.id, side });
    for (const o of plan.openings) {
      if (o.wallId === wall.id) this.blockers.push({ x: o.offset, y: o.sill + o.height / 2,
        w: (width + o.width) / 2, h: (height + o.height) / 2, label: 'Overlaps opening' });
    }
    for (const f of plan.fixtures) {
      if (f.id !== ignoreId && f.shape === 'rect' && f.attachment.wallId === wall.id && f.attachment.side === side)
        this.blockers.push({ x: f.attachment.offset, y: f.z + f.height / 2,
          w: (width + f.width) / 2, h: (height + f.height) / 2, label: 'Overlaps object' });
    }
  }

  sideAt(p: { x: number; y: number }): 1 | -1 {
    return this.dx * (p.y - this.origin.y) - this.dy * (p.x - this.origin.x) < 0 ? -1 : 1;
  }

  get offset(): number { return this.pose.x; }
  get bottom(): number { return this.pose.y - this.height / 2; }

  private conflict(): string {
    for (let i = 0; i < this.blockers.length; i++) {
      const b = this.blockers[i];
      if (Math.abs(this.pose.x - b.x) < b.w - .001 && Math.abs(this.pose.y - b.y) < b.h - .001) return b.label;
    }
    return '';
  }

  aim(along: number, elevation: number, fixedHeight = false): void {
    const w = this.width / 2, h = this.height / 2;
    const x = this.pose.x = Math.max(w, Math.min(this.length - w, along));
    const y = this.pose.y = Math.max(h, Math.min(this.wall.height - h, elevation + h));
    this.guides.align(this.pose, this.size, fixedHeight ? 0 : undefined);
    if (this.pose.x < w || this.pose.x > this.length - w || this.pose.y < h ||
        this.pose.y > this.wall.height - h || this.conflict()) {
      this.guides.reset();
      this.pose.x = x;
      this.pose.y = y;
    }
    this.warning = this.conflict();
    const l = this.offset - w, r = this.offset + w, b = this.bottom, t = b + this.height;
    this.outline.length = 0;
    this.outline.push(l,b,r,b, r,b,r,t, r,t,l,t, l,t,l,b);
  }
}
