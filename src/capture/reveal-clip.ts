import { Vector2, Vector4 } from '@iwsdk/core';

/** Most see-through windows clipped at once, and outline corners shared between them. */
export const MAX_CLIP_WINDOWS = 8;
export const MAX_CLIP_CORNERS = 128;

/**
 * One window through a wall, in world meters: the wall frame (o on the floor,
 * unit direction d, left normal n = (-d.z, d.x)), the slab the cut takes away
 * (b0..b1 across the wall, along n) and the outline (u along d from o, v = world y).
 */
export interface ClipWindow {
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  b0: number;
  b1: number;
  outline: { u: number; v: number }[];
}

/** Uniforms handed to Spark (extraUniforms): written in place, so Spark sees changes without re-linking. */
export function makeClipUniforms() {
  return {
    revealCount: { value: 0 },
    revealFrame: { value: Array.from({ length: MAX_CLIP_WINDOWS }, () => new Vector4()) },
    revealBand: { value: Array.from({ length: MAX_CLIP_WINDOWS }, () => new Vector4()) },
    /** Each outline's bounding box (u min, u max, v min, v max): most splats are rejected by it, without the polygon loop. */
    revealBox: { value: Array.from({ length: MAX_CLIP_WINDOWS }, () => new Vector4()) },
    revealPoly: { value: Array.from({ length: MAX_CLIP_CORNERS }, () => new Vector2()) },
  };
}
export type ClipUniforms = ReturnType<typeof makeClipUniforms>;

/** Write windows into the uniforms; windows past the limits are left out (and reported). */
export function writeClipUniforms(u: ClipUniforms, windows: ClipWindow[]): number {
  let n = 0;
  let corner = 0;
  for (const w of windows) {
    if (n >= MAX_CLIP_WINDOWS || corner + w.outline.length > MAX_CLIP_CORNERS) break;
    u.revealFrame.value[n]!.set(w.ox, w.oz, w.dx, w.dz);
    u.revealBand.value[n]!.set(w.b0, w.b1, corner, w.outline.length);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of w.outline) {
      if (p.u < u0) u0 = p.u;
      if (p.u > u1) u1 = p.u;
      if (p.v < v0) v0 = p.v;
      if (p.v > v1) v1 = p.v;
    }
    u.revealBox.value[n]!.set(u0, u1, v0, v1);
    for (const p of w.outline) u.revealPoly.value[corner++]!.set(p.u, p.v);
    n++;
  }
  u.revealCount.value = n;
  return n;
}

/**
 * GLSL: a splat may show through a window only if, seen from this eye, it
 * lies beyond the slab and the line from the eye to it passes through the
 * outline on both faces of the slab (only the far face when the eye stands
 * inside the slab, walking through a removed wall). Everything else (the
 * wall's own surface, frames on it, the room on this side) is dropped.
 */
export const CLIP_DECLS = /* glsl */ `
uniform int revealCount;
uniform vec4 revealFrame[${MAX_CLIP_WINDOWS}];
uniform vec4 revealBand[${MAX_CLIP_WINDOWS}];
uniform vec2 revealPoly[${MAX_CLIP_CORNERS}];
uniform vec4 revealBox[${MAX_CLIP_WINDOWS}];

bool revealInBox(vec2 q, vec4 box) {
    return q.x >= box.x && q.x <= box.y && q.y >= box.z && q.y <= box.w;
}

bool revealInOutline(vec2 q, int start, int count) {
    bool inside = false;
    for (int k = 0; k < ${MAX_CLIP_CORNERS}; k++) {
        if (k >= count) break;
        vec2 a = revealPoly[start + k];
        vec2 b = revealPoly[start + (k + 1 == count ? 0 : k + 1)];
        if ((a.y > q.y) != (b.y > q.y) && q.x < a.x + (q.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
    }
    return inside;
}

/** Where the eye-to-splat line meets the plane "across = b", in (u, v). */
vec2 revealCross(vec3 e, vec3 p, float ae, float ap, float b, vec2 o, vec2 d) {
    float t = (b - ae) / (ap - ae);
    vec3 q = e + t * (p - e);
    return vec2(dot(q.xz - o, d), q.y);
}

bool revealShows(vec3 p, vec3 e) {
    for (int w = 0; w < ${MAX_CLIP_WINDOWS}; w++) {
        if (w >= revealCount) break;
        vec2 o = revealFrame[w].xy;
        vec2 d = revealFrame[w].zw;
        vec2 n = vec2(-d.y, d.x);
        float b0 = revealBand[w].x;
        float b1 = revealBand[w].y;
        int start = int(revealBand[w].z + 0.5);
        int count = int(revealBand[w].w + 0.5);
        float ae = dot(e.xz - o, n);
        float ap = dot(p.xz - o, n);
        // The splat must be outside the slab.
        if (ap >= b0 && ap <= b1) continue;
        float far = ap > b1 ? b1 : b0;
        float near = ap > b1 ? b0 : b1;
        bool eyeInside = ae >= b0 && ae <= b1;
        // Beyond the far face, from the other side (or from inside the slab).
        if (!eyeInside && (ap > b1) == (ae > b1)) continue;
        // Cheap box tests on both faces first; the polygon loop only for what is inside both boxes.
        vec2 qFar = revealCross(e, p, ae, ap, far, o, d);
        if (!revealInBox(qFar, revealBox[w])) continue;
        vec2 qNear = eyeInside ? qFar : revealCross(e, p, ae, ap, near, o, d);
        if (!eyeInside && !revealInBox(qNear, revealBox[w])) continue;
        if (!revealInOutline(qFar, start, count)) continue;
        if (!eyeInside && !revealInOutline(qNear, start, count)) continue;
        return true;
    }
    return false;
}
`;

const CLIP_CALL = /* glsl */ `
    if (revealCount > 0) {
        mat3 revealRot = transpose(mat3(viewMatrix));
        vec3 revealP = revealRot * (viewCenter - viewMatrix[3].xyz);
        vec3 revealE = revealRot * (-viewMatrix[3].xyz);
        if (!revealShows(revealP, revealE)) {
            return;
        }
    }
`;

const ANCHOR = 'if (viewCenter.z >= 0.0) {\n        return;\n    }';

/** Spark's vertex shader with see-through clipping added (both kernels share the anchor). */
export function withRevealClip(vertexShader: string): string {
  const at = vertexShader.indexOf(ANCHOR);
  const main = vertexShader.indexOf('void main');
  if (at < 0 || main < 0) throw new Error('reveal clip: Spark vertex shader changed; regenerate and update the anchor');
  const end = at + ANCHOR.length;
  return vertexShader.slice(0, main) + CLIP_DECLS + '\n' + vertexShader.slice(main, end) + CLIP_CALL + vertexShader.slice(end);
}

/** The one set of clip uniforms, shared by the Spark renderer and the RevealSystem. */
export const revealClip = makeClipUniforms();
