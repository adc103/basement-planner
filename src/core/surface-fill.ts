/**
 * Fills the part of a floor or wall picture that a hidden object covers, from
 * the same picture around it, without an image model. Shading (the slow change
 * across the surface) is carried smoothly over the hole from its edges, and the
 * texture (rug pattern, boards, grain) is quilted from large pieces of the same
 * surface nearby, joined where they differ least (Efros and Freeman 2001).
 */
export interface FillImage {
  width: number;
  height: number;
  /** rgb, 3 floats a pixel, any range. */
  rgb: Float32Array;
  /** 1 where the picture can be trusted, 0 in the hole and where nothing was scanned. */
  valid: Uint8Array;
}

/** Smooth fill: averages of what is known, coarser and coarser, then back down into the gaps. */
function spread(rgb: Float32Array, weight: Float32Array, w: number, h: number): Float32Array {
  if (w <= 2 && h <= 2) {
    const sum = [0, 0, 0]; let n = 0;
    for (let i = 0; i < w * h; i++) { n += weight[i]!; for (let c = 0; c < 3; c++) sum[c]! += rgb[i * 3 + c]! * weight[i]!; }
    const out = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = n ? sum[c]! / n : 0;
    return out;
  }
  const W = Math.ceil(w / 2), H = Math.ceil(h / 2), up = new Float32Array(W * H * 3), uw = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, j = (y >> 1) * W + (x >> 1), k = weight[i]!;
    uw[j]! += k;
    for (let c = 0; c < 3; c++) up[j * 3 + c]! += rgb[i * 3 + c]! * k;
  }
  for (let j = 0; j < W * H; j++) if (uw[j]) { for (let c = 0; c < 3; c++) up[j * 3 + c]! /= uw[j]!; uw[j] = Math.min(1, uw[j]!); }
  const coarse = spread(up, uw, W, H), out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, k = weight[i]!;
    const fx = Math.max(0, Math.min(W - 1, (x - 0.5) / 2)), fy = Math.max(0, Math.min(H - 1, (y - 0.5) / 2));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), a = fx - x0, b = fy - y0;
    for (let c = 0; c < 3; c++) {
      const v = (coarse[(y0 * W + x0) * 3 + c]! * (1 - a) + coarse[(y0 * W + x1) * 3 + c]! * a) * (1 - b) +
        (coarse[(y1 * W + x0) * 3 + c]! * (1 - a) + coarse[(y1 * W + x1) * 3 + c]! * a) * b;
      out[i * 3 + c] = rgb[i * 3 + c]! * k + v * (1 - k);
    }
  }
  return out;
}

function boxBlur(a: Float32Array, w: number, h: number, ch: number, r: number): Float32Array {
  const pass = (src: Float32Array, n: number, lines: number, step: number, line: number) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) for (let c = 0; c < ch; c++) {
      const at = (i: number) => (l * line + Math.max(0, Math.min(n - 1, i)) * step) * ch + c;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += src[at(i)]!;
      for (let i = 0; i < n; i++) { out[at(i)] = sum / (2 * r + 1); sum += src[at(i + r + 1)]! - src[at(i - r)]!; }
    }
    return out;
  };
  return pass(pass(a, w, h, 1, w), h, w, w, 1);
}

export interface FillOptions {
  random?: () => number;
  /** Distance from the object, 1 where its shadow ends. The shadow is lifted off the surface inside that. */
  away?: Float32Array;
  /** The picture's rows are level lines on a wall, so a baseboard or rail carries on straight through the hole. */
  level?: boolean;
}

/** hole: 1 where the surface must be made up. Without `away`, everything else is returned as given. */
export function fillSurface(img: FillImage, hole: Uint8Array, options: FillOptions = {}): Float32Array {
  if (!options.level) return fill(img, hole, options);
  const { width: w, height: h } = img, rows = rowColors(img, hole, options.away);
  const flat = img.rgb.slice();
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) flat[i * 3 + c] = (flat[i * 3 + c]! / rows[((i / w) | 0) * 3 + c]!) * 0.5;
  const out = fill({ ...img, rgb: flat }, hole, options);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = out[i * 3 + c]! * 2 * rows[((i / w) | 0) * 3 + c]!;
  return out;
}

/** The usual colour of each row, from the nearest rows where enough of it shows. */
function rowColors(img: FillImage, hole: Uint8Array, away?: Float32Array): Float32Array {
  const { width: w, height: h } = img, out = new Float32Array(h * 3), good = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    const seen: number[] = [];
    for (let x = 0; x < w; x++) { const i = y * w + x; if (img.valid[i] && !hole[i] && (!away || away[i]! >= 0.6)) seen.push(i); }
    if (seen.length < 0.05 * w) continue;
    // The wall right beside the hole, not whatever is farther along.
    if (away) seen.sort((a, b) => away[a]! - away[b]!).splice(Math.ceil(0.12 * w));
    good[y] = 1;
    for (let c = 0; c < 3; c++) out[y * 3 + c] = Math.max(0.02, seen.map((i) => img.rgb[i * 3 + c]!).sort((a, b) => a - b)[seen.length >> 1]!);
  }
  for (let y = 0; y < h; y++) if (!good[y]) {
    let k = 1;
    while (k < h && !good[y - k] && !good[y + k]) k++;
    const from = good[y - k] ? y - k : good[y + k] ? y + k : -1;
    for (let c = 0; c < 3; c++) out[y * 3 + c] = from < 0 ? 0.5 : out[from * 3 + c]!;
  }
  return out;
}

function fill(img: FillImage, hole: Uint8Array, { random = seeded(7), away, level }: FillOptions): Float32Array {
  const { width: w, height: h } = img, n = w * h;
  const known = Uint8Array.from(img.valid, (v, i) => (v && !hole[i] ? 1 : 0));
  const out = img.rgb.slice();
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hole[y * w + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return out;
  // Shading apart from texture, so a piece from a bright spot fits a shadowed one. Only the same
  // surface counts: not the boards beside the rug, a cable or a dark gap.
  const r = Math.max(4, Math.round(w / 16));
  // Right beside the hole the object's own shadow darkens the floor, so that isn't learned from either.
  const shade = Math.round(0.14 * Math.max(x1 - x0, y1 - y0)), clear = known.slice();
  if (away) for (let i = 0; i < n; i++) { if (away[i]! < 1) clear[i] = 0; }
  else for (let y = Math.max(0, y0 - shade); y <= Math.min(h - 1, y1 + shade); y++) clear.fill(0, y * w + Math.max(0, x0 - shade), y * w + Math.min(w, x1 + shade + 1));
  const same: Float32Array<ArrayBufferLike> = Float32Array.from(clear);
  let low: Float32Array = new Float32Array(0);
  for (let round = 0; round < 3; round++) {
    low = spread(img.rgb, same, w, h);
    for (let k = 0; k < 3; k++) low = boxBlur(low, w, h, 3, r);
    const mean = middle(img.rgb, clear, w, x0 - 2 * r, y0 - 2 * r, x1 + 2 * r, y1 + 2 * r, h);
    for (let i = 0; i < n; i++) {
      let ok = clear[i]!;
      for (let c = 0; c < 3; c++) if (Math.abs(img.rgb[i * 3 + c]! - mean[c]!) > 0.3 * mean[c]! + 0.03) ok = 0;
      same[i] = ok;
    }
  }
  const detail = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) if (same[i]) for (let c = 0; c < 3; c++) detail[i * 3 + c] = img.rgb[i * 3 + c]! - low[i * 3 + c]!;
  const usable = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
    usable[(y + 1) * (w + 1) + x + 1] = usable[y * (w + 1) + x + 1]! + usable[(y + 1) * (w + 1) + x]! - usable[y * (w + 1) + x]! + (same[y * w + x] ? 1 : 0);
  const totals = new Float64Array((w + 1) * (h + 1) * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++)
    totals[((y + 1) * (w + 1) + x + 1) * 3 + c] = totals[(y * (w + 1) + x + 1) * 3 + c]! + totals[((y + 1) * (w + 1) + x) * 3 + c]! - totals[(y * (w + 1) + x) * 3 + c]! + detail[(y * w + x) * 3 + c]!;
  /** A piece's own tint, taken out so neighbours don't show as squares. */
  const tint = (s: number, size: number, c: number) => {
    const x = s % w, y = (s / w) | 0, at = (X: number, Y: number) => totals[(Y * (w + 1) + X) * 3 + c]!;
    return (at(x + size, y + size) - at(x + size, y) - at(x, y + size) + at(x, y)) / (size * size);
  };
  // Pieces as large as the surroundings allow, so a pattern keeps its shape.
  const done = new Float32Array(n * 3), set = Uint8Array.from(same);
  for (let i = 0; i < n * 3; i++) done[i] = detail[i]!;
  let size = 0, spots: number[] = [];
  for (const share of [0.17, 0.13, 0.1, 0.07, 0.05]) {
    size = Math.round(w * share);
    spots = [];
    for (let y = 0; y + size <= h; y += 2) for (let x = 0; x + size <= w; x += 2) {
      const good = usable[(y + size) * (w + 1) + x + size]! - usable[y * (w + 1) + x + size]! - usable[(y + size) * (w + 1) + x]! + usable[y * (w + 1) + x]!;
      if (good >= size * size * 0.985) spots.push(y * w + x);
    }
    if (spots.length > 60) break;
  }
  if (spots.length) {
    const lap = Math.max(4, Math.round(size * 0.3)), step = size - lap, uses = new Map<number, number>();
    for (let by = y0 - lap; by <= y1; by += step) for (let bx = x0 - lap; bx <= x1; bx += step) {
      // Compare on what is already there under this piece: earlier pieces and the real edge.
      const probe: number[] = [];
      for (let y = 0; y < size; y += 2) for (let x = (y >> 1) & 1; x < size; x += 2) {
        const X = bx + x, Y = by + y;
        if (X >= 0 && Y >= 0 && X < w && Y < h && set[Y * w + X]) probe.push(y * w + x);
      }
      const base = by * w + bx, cap = Math.max(1, Math.floor(probe.length / 500));
      let floor = Infinity;
      const beside = level && spots.some((s) => Math.abs(((s / w) | 0) - by) <= 3);
      const costs = new Float32Array(spots.length);
      for (let k = 0; k < spots.length; k++) {
        const s = spots[k]!;
        if (beside && Math.abs(((s / w) | 0) - by) > 3) { costs[k] = Infinity; continue; }
        const t = [tint(s, size, 0), tint(s, size, 1), tint(s, size, 2)];
        let d = 0;
        for (let q = 0; q < probe.length; q += cap) {
          const a = (base + probe[q]!) * 3, b = (s + probe[q]!) * 3;
          for (let c = 0; c < 3; c++) { const e = done[a + c]! - detail[b + c]! + t[c]!; d += e * e; }
        }
        // The same piece twice in one fill is what the eye catches.
        d *= 1 + 0.6 * (uses.get(cell(s, w, size)) ?? 0);
        costs[k] = d;
        if (d < floor) floor = d;
      }
      const near: number[] = [];
      for (let k = 0; k < spots.length; k++) if (costs[k]! <= floor * 1.1 + 1e-9) near.push(spots[k]!);
      const s = near[(random() * near.length) | 0]!;
      for (const at of around(cell(s, w, size))) uses.set(at, (uses.get(at) ?? 0) + 1);
      const t = [tint(s, size, 0), tint(s, size, 1), tint(s, size, 2)];
      // On a wall each row already has its colour, so a piece brings no bands of its own.
      const rowOf = (y: number, c: number) => {
        if (!level) return t[c]!;
        const x = s % w, Y = ((s / w) | 0) + y, at = (X: number, Z: number) => totals[(Z * (w + 1) + X) * 3 + c]!;
        return (at(x + size, Y + 1) - at(x + size, Y) - at(x, Y + 1) + at(x, Y)) / size;
      };
      const keep = seam(done, detail, set, hole, w, h, bx, by, s, size, lap);
      for (let y = 0; y < size; y++) for (let x = 0, own = [rowOf(y, 0), rowOf(y, 1), rowOf(y, 2)]; x < size; x++) {
        const X = bx + x, Y = by + y;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const i = Y * w + X, k = keep[y * size + x]!;
        if (!hole[i] || !k) continue;
        const from = (s + y * w + x) * 3, blend = set[i] ? k : 1;
        for (let c = 0; c < 3; c++) done[i * 3 + c] = done[i * 3 + c]! * (1 - blend) + (detail[from + c]! - own[c]!) * blend;
        set[i] = 1;
      }
    }
  }
  for (let i = 0; i < n; i++) if (hole[i]) for (let c = 0; c < 3; c++) out[i * 3 + c] = low[i * 3 + c]! + done[i * 3 + c]!;
  if (away) {
    // Around the object its shadow lies on real, scanned floor: keep the texture, take the darkness out.
    let own: Float32Array = spread(img.rgb, Float32Array.from(known), w, h);
    for (let k = 0; k < 2; k++) own = boxBlur(own, w, h, 3, Math.max(3, Math.round(r / 3)));
    for (let i = 0; i < n; i++) if (known[i]) for (let c = 0; c < 3; c++)
      out[i * 3 + c] = img.rgb[i * 3 + c]! * Math.max(0.7, Math.min(2.2, low[i * 3 + c]! / Math.max(0.02, own[i * 3 + c]!)));
  }
  return out;
}

/** The usual colour of what is known around the hole (the median, so an odd patch doesn't count). */
function middle(rgb: Float32Array, known: Uint8Array, w: number, x0: number, y0: number, x1: number, y1: number, h: number): number[] {
  const seen: number[][] = [[], [], []];
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y += 2) for (let x = Math.max(0, x0); x < Math.min(w, x1); x += 2) {
    const i = y * w + x;
    if (known[i]) for (let c = 0; c < 3; c++) seen[c]!.push(rgb[i * 3 + c]!);
  }
  // The shadow can take up all of that window: then look farther out.
  if (seen[0]!.length < 200 && (x0 > 0 || y0 > 0 || x1 < w || y1 < h)) {
    const dx = Math.max(8, (x1 - x0) >> 2), dy = Math.max(8, (y1 - y0) >> 2);
    return middle(rgb, known, w, x0 - dx, y0 - dy, x1 + dx, y1 + dy, h);
  }
  return seen.map((v) => v.sort((a, b) => a - b)[v.length >> 1] ?? 0);
}

const cell = (s: number, w: number, size: number) => Math.floor(Math.floor(s / w) / (size / 3)) * 1000 + Math.floor((s % w) / (size / 3));
const around = (c: number) => [c, c - 1, c + 1, c - 1000, c + 1000];

/** Where a new piece replaces what is there: past the least visible line through each overlap, softened by a pixel or two. */
function seam(done: Float32Array, detail: Float32Array, set: Uint8Array, hole: Uint8Array, w: number, h: number, bx: number, by: number, s: number, size: number, lap: number): Float32Array {
  const diff = new Float32Array(size * size);
  let left = false, top = false;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const X = bx + x, Y = by + y, i = Y * w + X;
    if (X < 0 || Y < 0 || X >= w || Y >= h || !set[i] || !hole[i]) continue;
    if (x < lap && y >= lap) left = true;
    if (y < lap && x >= lap) top = true;
    const from = (s + y * w + x) * 3;
    for (let c = 0; c < 3; c++) diff[y * size + x]! += (done[i * 3 + c]! - detail[from + c]!) ** 2;
  }
  const path = (at: (along: number, across: number) => number): Int32Array => {
    const cost = new Float32Array(size * lap), cut = new Int32Array(size);
    for (let a = 0; a < size; a++) for (let c = 0; c < lap; c++) {
      let best = a ? Infinity : 0;
      if (a) for (let k = Math.max(0, c - 1); k <= Math.min(lap - 1, c + 1); k++) best = Math.min(best, cost[(a - 1) * lap + k]!);
      cost[a * lap + c] = at(a, c) + best;
    }
    for (let a = size - 1; a >= 0; a--) {
      const lo = a === size - 1 ? 0 : Math.max(0, cut[a + 1]! - 1), hi = a === size - 1 ? lap - 1 : Math.min(lap - 1, cut[a + 1]! + 1);
      let best = lo;
      for (let k = lo; k <= hi; k++) if (cost[a * lap + k]! < cost[a * lap + best]!) best = k;
      cut[a] = best;
    }
    return cut;
  };
  const cutL = left ? path((a, c) => diff[a * size + c]!) : null, cutT = top ? path((a, c) => diff[c * size + a]!) : null;
  const keep = new Float32Array(size * size), soft = 4;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const l = cutL ? Math.max(0, Math.min(1, (x - cutL[y]! + soft) / (2 * soft))) : 1, t = cutT ? Math.max(0, Math.min(1, (y - cutT[x]! + soft) / (2 * soft))) : 1;
    keep[y * size + x] = Math.min(l, t);
  }
  // Gaps nothing has covered yet always take the new piece.
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const X = bx + x, Y = by + y;
    if (X >= 0 && Y >= 0 && X < w && Y < h && !set[Y * w + X]) keep[y * size + x] = 1;
  }
  return keep;
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
