import type { ScanWall } from './roomScan.js';
import { INCH_M } from './units.js';

// One small, bounded batch. Abort a large reveal rather than showing half a room.
export const MAX_EDGES = 512;
const STRIDE = 10;
export const REVEAL_SECONDS = 1.35;

/** Wire lattice on the observed faces of the Space Setup walls, in plan metres.
 * Build only on import. The wave advances across existing triangles, never
 * extending lines across a detected door or window. */
export class RoomReveal {
  private readonly edges = new Float32Array(MAX_EDGES * STRIDE);
  readonly positions = new Float32Array(MAX_EDGES * 12);
  readonly colors = new Uint8Array(MAX_EDGES * 16);
  count = 0;
  private cell = 38;
  private height = 1;
  private x = 0;
  private z = 0;
  private dx = 0;
  private dz = 0;

  build(walls: readonly ScanWall[], height: number): boolean {
    this.cell = 38;
    if (this.layout(walls, height)) return true;
    // Large basements use larger triangles, keeping the same buffer budget.
    this.cell = 96;
    return this.layout(walls, height);
  }

  private layout(walls: readonly ScanWall[], height: number): boolean {
    this.count = 0;
    if (height <= 0 || walls.length > 64) return false;
    this.height = height * INCH_M;
    for (const wall of walls) {
      const dx = wall.b.x - wall.a.x, dz = wall.b.y - wall.a.y;
      const length = Math.hypot(dx, dz);
      if (length < 1) continue;
      this.dx = dx / length;
      this.dz = dz / length;
      const seen = wall.seenSide;
      const face = seen && dx * (seen.y - wall.a.y) < dz * (seen.x - wall.a.x) ? -1 : 1;
      const holes = wall.openings?.slice().sort((a,b) => a.offset - b.offset);
      for (let i = 0; i < (wall.bothFaces ? 2 : 1); i++) {
        const offset = ((wall.thickness ?? 0) / 2 + 0.4) * (i ? -face : face);
        this.x = wall.a.x - this.dz * offset;
        this.z = wall.a.y + this.dx * offset;
        let start = 0;
        if (holes) for (const hole of holes) {
          const left = Math.max(start, hole.offset - hole.width / 2);
          const right = Math.min(length, hole.offset + hole.width / 2);
          if (right <= left) continue;
          this.panel(start, left, 0, height);
          this.panel(left, right, 0, Math.min(height, hole.sill));
          this.panel(left, right, hole.sill + hole.height, height);
          start = right;
        }
        this.panel(start, length, 0, height);
        if (this.count > MAX_EDGES) {
          this.count = 0;
          return false;
        }
      }
    }
    return this.count > 0;
  }

  private panel(a: number, b: number, bottom: number, top: number): void {
    if (b - a < 0.1 || top - bottom < 0.1) return;
    const cols = Math.min(12, Math.ceil((b-a)/this.cell));
    const rows = Math.min(5, Math.ceil((top-bottom)/this.cell));
    const w = (b-a)/cols, h = (top-bottom)/rows;
    for (let j=0; j<rows; j++) {
      const y = bottom+j*h;
      for (let i=0; i<cols; i++) {
        const x = a+i*w;
        if (!j) this.edge(x,y,x+w,y,true);
        if (!i) this.edge(x,y,x,y+h,true);
        this.edge(x+w,y,x+w,y+h,i===cols-1);
        this.edge(x,y+h,x+w,y+h,j===rows-1);
        const rising = (i+j)%2 === 0;
        this.edge(rising ? x : x+w,y,rising ? x+w : x,y+h,false);
      }
    }
  }

  private edge(u: number, y: number, end: number, top: number, outline: boolean): void {
    if (this.count > MAX_EDGES) return;
    const k = this.count++ * STRIDE;
    if (k >= this.edges.length) return;
    const e = this.edges;
    e[k] = (this.x+u*this.dx)*INCH_M;
    e[k+1] = y*INCH_M;
    e[k+2] = (this.z+u*this.dz)*INCH_M;
    e[k+3] = (end-u)*this.dx*INCH_M;
    e[k+4] = (top-y)*INCH_M;
    e[k+5] = (end-u)*this.dz*INCH_M;
    const s = (outline ? 0.004 : 0.0025) / Math.hypot(top-y,end-u);
    e[k+6] = -(top-y)*this.dx*s;
    e[k+7] = (end-u)*s;
    e[k+8] = -(top-y)*this.dz*s;
    e[k+9] = outline ? 1 : 0;
  }

  /** Clip each stroke to the rising front. Inner diagonals dissolve first. */
  frame(seconds: number): number {
    if (seconds <= 0 || seconds >= REVEAL_SECONDS) return 0;
    const front = seconds / 0.89;
    const fade = Math.min(1, (REVEAL_SECONDS-seconds)/0.36, seconds/0.09);
    const e = this.edges;
    let n = 0;
    for (let k=0; k<this.count*STRIDE; k+=STRIDE) {
      const h = front*this.height - e[k+1];
      if (h <= 0) continue;
      const fraction = e[k+4] > 0 ? Math.min(1, h/e[k+4]) : 1;
      const trail = Math.max(0,1 - Math.max(0,h-e[k+4])/this.height*2.6);
      const alpha = fade*(e[k+9] ? 0.38 + 0.44*trail : 0.56*trail);
      if (alpha < 0.01) continue;
      for (let j=0; j<4; j++) {
        const t = j >= 2 ? fraction : 0;
        const side = j === 0 || j === 3 ? -1 : 1;
        const p = n*12+j*3, c = n*16+j*4;
        for (let axis=0; axis<3; axis++)
          this.positions[p+axis] = e[k+axis] + e[k+3+axis]*t + side*e[k+6+axis];
        this.colors[c] = 42 + 90*trail;
        this.colors[c+1] = 177 + 60*trail;
        this.colors[c+2] = 255;
        this.colors[c+3] = 255*alpha;
      }
      n++;
    }
    return n;
  }
}
