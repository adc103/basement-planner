/**
 * Points on a wall's face: u inches along the wall from its node a, v inches
 * up from the floor. Used to draw cut-outs: snapping to the wall's edges and
 * to the corners already placed, so squares come out square.
 */
export interface FacePoint {
  u: number;
  v: number;
}

export interface FaceSnap {
  p: FacePoint;
  /** Lines it lined up with, for drawing: 'u' = vertical line at u, 'v' = level line at v. */
  guides: { axis: 'u' | 'v'; at: number }[];
}

/**
 * Snap a point on a wall face: to the floor, the wall's top and ends, and level
 * or plumb with earlier corners; whole inches otherwise. Kept on the wall.
 */
export function snapFacePoint(raw: FacePoint, wall: { length: number; height: number }, anchors: FacePoint[], tolerance: number): FaceSnap {
  const guides: FaceSnap['guides'] = [];
  const pick = (value: number, targets: number[], axis: 'u' | 'v'): number => {
    let best: number | null = null;
    for (const t of targets) if (Math.abs(t - value) <= tolerance && (best === null || Math.abs(t - value) < Math.abs(best - value))) best = t;
    if (best === null) return Math.round(value);
    guides.push({ axis, at: best });
    return best;
  };
  const u = pick(raw.u, [0, wall.length, ...anchors.map((a) => a.u)], 'u');
  const v = pick(raw.v, [0, wall.height, ...anchors.map((a) => a.v)], 'v');
  return { p: { u: Math.min(wall.length, Math.max(0, u)), v: Math.min(wall.height, Math.max(0, v)) }, guides };
}

/** Even-odd test: is the point inside the outline? */
export function insideOutline(p: FacePoint, outline: FacePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[i]!;
    const b = outline[j]!;
    if (a.v > p.v !== b.v > p.v && p.u < ((b.u - a.u) * (p.v - a.v)) / (b.v - a.v) + a.u) inside = !inside;
  }
  return inside;
}

export function wallFaceSide(a:{x:number;y:number},b:{x:number;y:number},p:{x:number;y:number}):1|-1{
  return (b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x)>=0?1:-1;
}
