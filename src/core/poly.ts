import { add, cross, dot, perp, scale, sub, type Vec2 } from './geom2d.js';

/** Convex hull (Andrew's monotone chain), counter-clockwise, no duplicate end point. */
export function convexHull(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (
      lower.length >= 2 &&
      cross(sub(lower[lower.length - 1], lower[lower.length - 2]), sub(p, lower[lower.length - 2])) <= 1e-9
    )
      lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (
      upper.length >= 2 &&
      cross(sub(upper[upper.length - 1], upper[upper.length - 2]), sub(p, upper[upper.length - 2])) <= 1e-9
    )
      upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function segmentsIntersect(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2): boolean {
  const d1 = cross(sub(q2, q1), sub(p1, q1));
  const d2 = cross(sub(q2, q1), sub(p2, q1));
  const d3 = cross(sub(p2, p1), sub(q1, p1));
  const d4 = cross(sub(p2, p1), sub(q2, p1));
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True if segment ab crosses or lies inside the polygon. */
export function segmentHitsPolygon(a: Vec2, b: Vec2, poly: Vec2[]): boolean {
  if (poly.length < 3) return false;
  if (pointInPolygon(a, poly) || pointInPolygon(b, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    if (segmentsIntersect(a, b, poly[i], poly[(i + 1) % poly.length])) return true;
  }
  return false;
}

export function centroid(poly: Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = poly.length || 1;
    return { x: poly.reduce((s, p) => s + p.x, 0) / n, y: poly.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** Minimum-area rectangle of a convex hull; prefer the long axis and canonical yaw. */
export function minimumAreaRectangleYaw(hull: readonly Vec2[]): number {
  let bestArea = Infinity,
    bestYaw = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i],
      b = hull[(i + 1) % hull.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-8) continue;
    const angle = Math.atan2(b.y - a.y, b.x - a.x),
      c = Math.cos(angle),
      s = Math.sin(angle);
    let loX = Infinity,
      hiX = -Infinity,
      loY = Infinity,
      hiY = -Infinity;
    for (const p of hull) {
      const x = p.x * c + p.y * s,
        y = -p.x * s + p.y * c;
      loX = Math.min(loX, x);
      hiX = Math.max(hiX, x);
      loY = Math.min(loY, y);
      hiY = Math.max(hiY, y);
    }
    const w = hiX - loX,
      d = hiY - loY,
      area = w * d;
    const axis = angle + (d > w ? Math.PI / 2 : 0),
      yaw = ((((axis + Math.PI / 2) % Math.PI) + Math.PI) % Math.PI) - Math.PI / 2;
    if (area < bestArea - 1e-7 || (Math.abs(area - bestArea) <= 1e-7 && Math.abs(yaw) < Math.abs(bestYaw))) {
      bestArea = area;
      bestYaw = yaw;
    }
  }
  return bestYaw;
}

/** A proper overlap of convex polygons, with an optional tolerance in plan units. */
export function convexOverlap(a: Vec2[], b: Vec2[], tolerance = 0): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const axis = perp(sub(poly[(i + 1) % poly.length]!, poly[i]!));
      const length = Math.hypot(axis.x, axis.y);
      if (length < 1e-9) continue;
      const slack = tolerance * length;
      const first = a.map(p => dot(p, axis));
      const second = b.map(p => dot(p, axis));
      if (Math.min(...first) >= Math.max(...second) - slack ||
          Math.min(...second) >= Math.max(...first) - slack) return false;
    }
  }
  return true;
}

/** Keep the portion of a polygon on the positive side of an oriented line. */
export function clipHalfPlane(poly: Vec2[], origin: Vec2, axis: Vec2): Vec2[] {
  const result: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const u = dot(sub(a, origin), axis), v = dot(sub(b, origin), axis);
    if (u >= 0) result.push(a);
    if ((u < 0) !== (v < 0)) result.push(add(a, scale(sub(b, a), u / (u - v))));
  }
  return result;
}
