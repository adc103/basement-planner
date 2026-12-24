/** An enlarged piece of an attached photo, with marked points drawn on it, so
 * the assistant can place points precisely and check where they landed. */
export type ViewBox = [left: number, top: number, right: number, bottom: number];
export type ViewPoint = [number, number];
export type PhotoViewSpec = { box?: ViewBox; points?: ViewPoint[]; closed?: boolean; edges?: [number, number][] };

const SIZE = 1024;
const SMALLEST = 0.08;

/** The crop to show: the asked box, else the marked points with room around them. */
export function viewBox({ box, points }: PhotoViewSpec): ViewBox {
  let asked = box;
  if (!asked && points?.length) {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const pad = Math.max(0.04, 0.2 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
    asked = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
  }
  if (!asked) return [0, 0, 1, 1];
  const span = (a: number, b: number): [number, number] => {
    const size = Math.min(1, Math.max(SMALLEST, Math.abs(b - a)));
    const start = Math.min(1 - size, Math.max(0, (a + b - size) / 2));
    return [start, start + size];
  };
  const [left, right] = span(asked[0], asked[2]), [top, bottom] = span(asked[1], asked[3]);
  return [left, top, right, bottom];
}

/** Round scale values, in whole-photo coordinates, inside one side of the crop. */
export function ticks(from: number, to: number): number[] {
  const step = [0.01, 0.02, 0.05, 0.1, 0.2].find(s => (to - from) / s <= 8) ?? 0.25;
  const out: number[] = [];
  for (let i = Math.ceil(from / step - 1e-6); i * step <= to + 1e-6; i++) out.push(Math.round(i * step * 100) / 100 + 0);
  return out;
}

export async function renderPhotoView(photo: Blob, spec: PhotoViewSpec): Promise<Blob> {
  const image = await createImageBitmap(photo);
  try {
    const [left, top, right, bottom] = viewBox(spec);
    const w = (right - left) * image.width, h = (bottom - top) * image.height;
    const scale = Math.min(8, SIZE / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const c = canvas.getContext('2d');
    if (!c) throw Error('No drawing context.');
    c.drawImage(image, left * image.width, top * image.height, w, h, 0, 0, canvas.width, canvas.height);
    const px = (x: number) => (x - left) / (right - left) * canvas.width;
    const py = (y: number) => (y - top) / (bottom - top) * canvas.height;

    const points = spec.points ?? [];
    c.strokeStyle = '#39ff6a';
    c.lineWidth = 1.5;
    c.beginPath();
    if (spec.edges) {
      for (const [a, b] of spec.edges) {
        c.moveTo(px(points[a]![0]), py(points[a]![1]));
        c.lineTo(px(points[b]![0]), py(points[b]![1]));
      }
    } else {
      points.forEach(([x, y], i) => (i ? c.lineTo(px(x), py(y)) : c.moveTo(px(x), py(y))));
      if (spec.closed && points.length > 2) c.closePath();
    }
    c.stroke();
    c.font = 'bold 14px sans-serif';
    points.forEach(([x, y], i) => {
      // An open ring keeps the pixels under the point visible.
      c.beginPath();
      c.arc(px(x), py(y), 7, 0, Math.PI * 2);
      c.stroke();
      c.fillStyle = '#39ff6a';
      c.fillText(String(i + 1), px(x) + 9, py(y) - 9);
    });

    c.font = '12px sans-serif';
    const label = (text: string, x: number, y: number) => {
      c.fillStyle = '#000';
      c.fillRect(x, y, c.measureText(text).width + 4, 14);
      c.fillStyle = '#ffe14d';
      c.fillText(text, x + 2, y + 11);
    };
    c.strokeStyle = '#ffe14d';
    c.beginPath();
    for (const x of ticks(left, right)) { c.moveTo(px(x), 0); c.lineTo(px(x), 10); }
    for (const y of ticks(top, bottom)) { c.moveTo(0, py(y)); c.lineTo(10, py(y)); }
    c.stroke();
    for (const x of ticks(left, right)) label(x.toFixed(2), Math.min(px(x), canvas.width - 32), 11);
    for (const y of ticks(top, bottom)) if (py(y) > 28) label(y.toFixed(2), 11, Math.min(py(y) - 7, canvas.height - 14));

    const out = await new Promise<Blob | null>(done => canvas.toBlob(done, 'image/jpeg', 0.85));
    if (!out) throw Error('Could not prepare the image.');
    return out;
  } finally {
    image.close();
  }
}
