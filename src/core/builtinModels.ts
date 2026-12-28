import { DeclarativeModelSchema, type DeclarativeModel, type ProceduralModel } from './proceduralModel.js';

type Part = DeclarativeModel['parts'][number];
type Vec = [number, number, number];
const box = (size: Vec, pos: Vec, material: string, mirrorX = false): Part => ({ type: 'box', size, pos, material, mirrorX });
const cylinder = (radius: number, height: number, pos: Vec, material: string): Part =>
  ({ type: 'cylinder', radiusTop: radius, radiusBottom: radius, height, pos, material });
const fabric = { color: '#647f88', finish: 'fabric' } as const;
const cushion = { color: '#86a1a7', finish: 'fabric' } as const;
const wood = { color: '#9b653e', finish: 'wood' } as const;
const darkWood = { color: '#68462f', finish: 'wood' } as const;
const steel = { color: '#939da3', finish: 'metal' } as const;
const darkMetal = { color: '#32383b', finish: 'metal' } as const;
const white = { color: '#dbded8', finish: 'matte' } as const;

const linen = { color: '#d9d2c4', finish: 'fabric' } as const;
const oak = { color: '#b98d5f', finish: 'wood' } as const;
const stone = { color: '#dcdad5', finish: 'matte', roughness: 0.3 } as const;
const porcelain = { color: '#f0efeb', finish: 'matte', roughness: 0.22 } as const;
const chrome = { color: '#c3c8cb', finish: 'metal', roughness: 0.25 } as const;
const paint = { color: '#e6e3db', finish: 'matte' } as const;
const black = { color: '#1e2123', finish: 'matte', roughness: 0.4 } as const;
// 'matte' only for its plain texture: metal is drawn brushed.
const mirrorGlass = { color: '#b4c4cc', finish: 'matte', metalness: 0.6, roughness: 0.08 } as const;

function model(bounds: Vec, materials: DeclarativeModel['materials'], parts: Part[]): DeclarativeModel {
  return DeclarativeModelSchema.parse({ bounds, materials, parts });
}

/** Cabinet fronts side by side, with a gap round each and a bar handle. */
function fronts(w: number, face: number, z0: number, z1: number, count: number, kind: 'doors' | 'drawers', columns = 1): Part[] {
  const out: Part[] = [], h = z1 - z0;
  if (kind === 'doors') {
    const each = w / count;
    for (let i = 0; i < count; i++) {
      const x = -w / 2 + each * (i + 0.5), left = count > 1 && i % 2 === 0;
      out.push(box([each - 0.4, 0.8, h - 0.4], [x, face - 0.4, (z0 + z1) / 2], 'fronts'));
      out.push(box([0.5, 0.6, Math.min(6, h / 3)], [x + (left ? 1 : -1) * (each / 2 - 2), face - 1.1, z0 + h * (z0 > 40 ? 0.25 : 0.75)], 'handles'));
    }
  } else {
    const each = h / count, wide = w / columns;
    for (let c = 0; c < columns; c++) for (let i = 0; i < count; i++) {
      const x = -w / 2 + wide * (c + 0.5), z = z0 + each * (i + 0.5);
      out.push(box([wide - 0.4, 0.8, each - 0.4], [x, face - 0.4, z], 'fronts'));
      out.push(box([Math.min(6, wide / 3), 0.6, 0.5], [x, face - 1.1, z + each / 4], 'handles'));
    }
  }
  return out;
}
/** A base cabinet: toe kick, box, fronts and a counter that overhangs a little. */
function cabinet(w: number, d: number, h: number, front: Part[]): Part[] {
  return [
    box([w - 2, d - 5, 4], [0, 1.5, 2], 'dark'),
    box([w - 1, d - 2.4, h - 5.5], [0, 0.7, 4 + (h - 5.5) / 2], 'body'),
    box([w, d, 1.5], [0, 0, h - 0.75], 'top'),
    ...front,
  ];
}
const faucet = (x: number, y: number, z: number): Part[] => [
  cylinder(0.6, 7, [x, y, z + 3.5], 'chrome'),
  box([0.9, 5, 0.9], [x, y - 2.4, z + 6.6], 'chrome'),
];
/** A basin sunk in a counter, as its rim and dark inside. */
const basin = (x: number, z: number, w: number, d: number, y = -0.5): Part[] => [
  box([w, d, 0.5], [x, y, z + 0.1], 'basin'),
  box([w - 2, d - 2, 0.3], [x, y, z + 0.25], 'bowl'),
];
const bedParts = (w: number, d: number, pillows: number): Part[] => [
  box([w, 3, 44], [0, d / 2 - 1.5, 22], 'frame'),
  box([w, d - 3, 10], [0, -1.5, 8], 'frame'),
  box([w - 2, d - 5, 10], [0, -1, 18], 'mattress'),
  box([w - 1, d * 0.62, 5], [0, -d / 2 + 1 + d * 0.31, 22], 'bedding'),
  ...Array.from({ length: pillows }, (_, i): Part => {
    const each = (w - 6) / pillows;
    return box([each - 2, 14, 5], [-(w - 6) / 2 + each * (i + 0.5), d / 2 - 13, 25], 'pillows');
  }),
];
/** A washer or dryer. */
const laundry = (door: string): Part[] => [
  box([27, 28.5, 38.5], [0, 0.75, 19.75], 'body'),
  box([26, 0.6, 4.5], [0, -13.8, 36], 'dark'),
  { type: 'cylinder', radiusTop: 9, radiusBottom: 9, height: 1, radialSegments: 16, pos: [0, -14, 19], rot: [Math.PI / 2, 0, 0], material: 'ring' },
  { type: 'cylinder', radiusTop: 7, radiusBottom: 7, height: 0.6, radialSegments: 16, pos: [0, -14.6, 19], rot: [Math.PI / 2, 0, 0], material: door },
  cylinder(1, 0.6, [9, -14, 36], 'ring'),
];

export const BUILTIN_MODELS: Readonly<Record<string, DeclarativeModel>> = Object.freeze({
  couch: model([84, 36, 34], { body: fabric, cushions: cushion, legs: darkWood }, [
    box([82, 35, 9], [0, 0, 8], 'body'),
    box([9, 36, 25], [37.5, 0, 16], 'body', true),
    box([66, 8, 25], [0, 13, 21.5], 'body'),
    box([32.5, 25, 6], [16.5, -3, 15.5], 'cushions', true),
    box([32.5, 5, 15], [16.5, 6.5, 24], 'cushions', true),
    box([4, 4, 4], [36, -13, 2], 'legs', true),
    box([4, 4, 4], [36, 13, 2], 'legs', true),
  ]),
  sectional: model([108, 84, 34], { body: fabric, cushions: cushion, legs: darkWood }, [
    box([106, 35, 9], [0, 24, 8], 'body'),
    box([36, 47, 9], [-35.5, -17, 8], 'body'),
    box([108, 8, 26], [0, 38, 21], 'body'),
    box([8, 36, 19], [50, 24, 13.5], 'body'),
    box([8, 78, 26], [-50, -3, 21], 'body'),
    box([30, 27, 6], [30.5, 20, 15.5], 'cushions'),
    box([30, 27, 6], [0, 20, 15.5], 'cushions'),
    box([30, 27, 6], [-30.5, 20, 15.5], 'cushions'),
    box([28, 46, 6], [-31.5, -17, 15.5], 'cushions'),
    box([44, 5, 14], [23, 31, 25.5], 'cushions'),
    box([44, 5, 14], [-22, 31, 25.5], 'cushions'),
    box([4, 4, 4], [48, 38, 2], 'legs', true),
    box([4, 4, 4], [48, 9, 2], 'legs'),
    box([4, 4, 4], [-50, -38, 2], 'legs'),
  ]),
  armchair: model([34, 34, 34], { body: fabric, cushions: cushion, legs: darkWood }, [
    box([32, 32, 8], [0, 1, 9], 'body'),
    box([6, 33, 18], [14, 0.5, 14], 'body', true),
    box([22, 7, 23], [0, 13.5, 22.5], 'body'),
    box([21.5, 24, 6], [0, -3, 16], 'cushions'),
    box([20, 4, 14], [0, 8, 25.5], 'cushions'),
    box([2.5, 2.5, 5], [13, -13, 2.5], 'legs', true),
    box([2.5, 2.5, 5], [13, 14, 2.5], 'legs', true),
  ]),
  'coffee-table': model([48, 24, 18], { top: oak, legs: darkWood }, [
    box([48, 24, 1.5], [0, 0, 17.25], 'top'),
    box([42, 18, 1], [0, 0, 5], 'top'),
    box([2, 2, 16.5], [22, -10, 8.25], 'legs', true),
    box([2, 2, 16.5], [22, 10, 8.25], 'legs', true),
  ]),
  'tv-stand': model([60, 16, 22], { top: oak, body: darkWood, fronts: oak, handles: darkMetal }, [
    box([60, 16, 1.2], [0, 0, 21.4], 'top'),
    box([58, 14.4, 15.8], [0, 0.7, 12.9], 'body'),
    ...fronts(58, -6.4, 5.4, 20.6, 4, 'doors'),
    box([2, 2, 5], [26, -5, 2.5], 'body', true),
    box([2, 2, 5], [26, 5, 2.5], 'body', true),
  ]),
  tv: model([57, 2.5, 33], { frame: black, screen: { color: '#1d272e', finish: 'matte', roughness: 0.18 } }, [
    box([57, 1.2, 33], [0, -0.4, 16.5], 'frame'),
    box([56.2, 0.25, 32], [0, -1.1, 16.6], 'screen'),
    box([24, 1.7, 14], [0, 0.4, 14], 'frame'),
  ]),
  bookshelf: model([36, 12, 72], { body: oak, back: darkWood, books: { color: '#7c4a3f', finish: 'matte' }, books2: { color: '#4f6676', finish: 'matte' } }, [
    box([1.2, 12, 72], [17.4, 0, 36], 'body', true),
    ...[0.6, 15, 29.4, 43.8, 58.2, 71.4].map((z) => box([33.6, 11.6, 1.2], [0, 0, z], 'body')),
    box([34, 0.5, 71], [0, 5.6, 36], 'back'),
    box([12, 7, 9.5], [-9, 1, 20.4], 'books'),
    box([9, 7, 10.5], [10, 1, 35.3], 'books2'),
    box([15, 7, 9], [-7, 1, 49], 'books2'),
    box([8, 7, 9.5], [9, 1, 6], 'books'),
  ]),
  treadmill: model([34, 74, 56], { frame: darkMetal, belt: black, rails: steel, screen: { color: '#33505f', finish: 'matte', roughness: 0.2 } }, [
    box([34, 74, 6], [0, 0, 4], 'frame'),
    box([22, 62, 0.8], [0, 5, 7.3], 'belt'),
    box([4.4, 64, 0.8], [13.6, 4, 7.6], 'rails', true),
    { type: 'box', size: [2.5, 3, 47], pos: [14.5, -28, 29], rot: [-0.12, 0, 0], material: 'frame', mirrorX: true },
    box([2, 22, 2], [14.5, -20, 38], 'rails', true),
    { type: 'box', size: [31, 3, 13], pos: [0, -32, 49], rot: [-0.25, 0, 0], material: 'frame' },
    { type: 'box', size: [16, 0.6, 8], pos: [0, -30.1, 49.6], rot: [-0.25, 0, 0], material: 'screen' },
  ]),
  'pool-table': model([100, 56, 32], { rails: darkWood, felt: { color: '#2f6b4f', finish: 'fabric' }, legs: darkWood, pockets: black }, [
    box([90, 46, 1], [0, 0, 30], 'felt'),
    box([96, 52, 5], [0, 0, 27], 'legs'),
    box([100, 5, 2.6], [0, 25.5, 30.7], 'rails'),
    box([100, 5, 2.6], [0, -25.5, 30.7], 'rails'),
    box([5, 46, 2.6], [47.5, 0, 30.7], 'rails', true),
    ...[-22, 22].map((y) => cylinder(2.6, 0.4, [44, y, 30.8], 'pockets')),
    ...[-22, 22].map((y) => cylinder(2.6, 0.4, [-44, y, 30.8], 'pockets')),
    ...[-22, 22].map((y) => cylinder(2.4, 0.4, [0, y, 30.8], 'pockets')),
    box([7, 7, 25], [40, -20, 12.5], 'legs', true),
    box([7, 7, 25], [40, 20, 12.5], 'legs', true),
  ]),
  'bed-queen': model([64, 84, 44], { frame: darkWood, bedding: { color: '#7d929a', finish: 'fabric' }, mattress: linen, pillows: { color: '#f1eee7', finish: 'fabric' } }, bedParts(64, 84, 2)),
  'bed-twin': model([42, 79, 44], { frame: oak, bedding: { color: '#8d9a80', finish: 'fabric' }, mattress: linen, pillows: { color: '#f1eee7', finish: 'fabric' } }, bedParts(42, 79, 1)),
  nightstand: model([22, 18, 26], { top: oak, body: oak, fronts: oak, handles: darkMetal, legs: darkWood }, [
    box([22, 18, 1], [0, 0, 25.5], 'top'),
    box([20.5, 15.6, 19], [0, 0.8, 15.5], 'body'),
    ...fronts(20.5, -7, 6.2, 24.8, 2, 'drawers'),
    box([1.6, 1.6, 6], [9, -5.5, 3], 'legs', true),
    box([1.6, 1.6, 6], [9, 6.5, 3], 'legs', true),
  ]),
  dresser: model([60, 18, 34], { top: oak, body: oak, fronts: oak, handles: darkMetal, legs: darkWood }, [
    box([60, 18, 1.2], [0, 0, 33.4], 'top'),
    box([58, 15.6, 27.8], [0, 0.8, 18.9], 'body'),
    ...fronts(58, -7, 5.2, 32.6, 3, 'drawers', 2),
    box([2, 2, 5], [27, -5.5, 2.5], 'legs', true),
    box([2, 2, 5], [27, 6.5, 2.5], 'legs', true),
  ]),
  wardrobe: model([40, 24, 80], { body: paint, fronts: white, handles: darkMetal, dark: darkMetal }, [
    box([38, 20, 3], [0, 1, 1.5], 'dark'),
    box([40, 22, 77], [0, 1, 41.5], 'body'),
    ...fronts(39, -10, 3.4, 79.4, 2, 'doors'),
  ]),
  desk: model([55, 28, 30], { top: oak, legs: darkMetal, body: paint, fronts: white, handles: darkMetal }, [
    box([55, 28, 1.2], [0, 0, 29.4], 'top'),
    box([15, 24, 27], [18.5, 0.6, 15.3], 'body'),
    ...fronts(15, -11.4, 2, 28.6, 3, 'drawers').map((p): Part => ('pos' in p ? { ...p, pos: [p.pos[0] + 18.5, p.pos[1], p.pos[2]] } : p)),
    box([1.6, 1.6, 28.8], [-25.5, -11.5, 14.4], 'legs'),
    box([1.6, 1.6, 28.8], [-25.5, 11.5, 14.4], 'legs'),
    box([1.4, 22, 1.4], [-25.5, 0, 4], 'legs'),
  ]),
  'desk-chair': model([26, 26, 38], { seat: { color: '#3f474c', finish: 'fabric' }, back: { color: '#4d565c', finish: 'fabric' }, legs: darkMetal }, [
    box([20, 20, 3.5], [0, -1, 19.5], 'seat'),
    box([18, 2.5, 16], [0, 9.5, 30], 'back'),
    box([2, 1.5, 12], [0, 10.6, 20], 'legs'),
    cylinder(1.2, 13, [0, 0, 11], 'legs'),
    { type: 'box', size: [25, 2.2, 1.8], pos: [0, 0, 3.2], rot: [0, 0, 0.4], material: 'legs' },
    { type: 'box', size: [25, 2.2, 1.8], pos: [0, 0, 3.2], rot: [0, 0, 1.45], material: 'legs' },
    ...[[11, 4.7], [-11, -4.7], [1.3, 11.6], [-1.3, -11.6]].map(([x, y]) => cylinder(1.1, 2.2, [x!, y!, 1.1], 'legs')),
    box([1.6, 11, 1.4], [11, 0, 27], 'legs', true),
    box([1.4, 1.4, 7], [11, 2, 23.5], 'legs', true),
  ]),
  vanity: model([36, 21, 42], { top: stone, body: paint, fronts: paint, handles: darkMetal, basin: porcelain, bowl: { color: '#c9cbc9', finish: 'matte' }, chrome, dark: darkMetal }, [
    ...cabinet(36, 21, 34, fronts(35, -8.1, 4.4, 32.2, 2, 'doors')),
    ...basin(0, 34, 18, 13), ...faucet(0, 7.5, 34),
  ]),
  'vanity-double': model([60, 21, 42], { top: stone, body: paint, fronts: paint, handles: darkMetal, basin: porcelain, bowl: { color: '#c9cbc9', finish: 'matte' }, chrome, dark: darkMetal }, [
    ...cabinet(60, 21, 34, fronts(59, -8.1, 4.4, 32.2, 4, 'doors')),
    ...basin(-15, 34, 17, 13), ...faucet(-15, 7.5, 34), ...basin(15, 34, 17, 13), ...faucet(15, 7.5, 34),
  ]),
  toilet: model([19, 28, 30], { body: porcelain, seat: white, chrome }, [
    { type: 'cylinder', radiusTop: 6, radiusBottom: 5, height: 14, radialSegments: 14, pos: [0, -2, 7], material: 'body' },
    box([9, 14, 14], [0, 5, 7], 'body'),
    { type: 'extrude', shape: [[-7, 7], [-7.6, 0], [-7, -7], [-5, -11.5], [-2, -13.6], [2, -13.6], [5, -11.5], [7, -7], [7.6, 0], [7, 7]], depth: 3, pos: [0, 0, 14.7], material: 'body' },
    { type: 'extrude', shape: [[-6.8, 6.5], [-7.4, 0], [-6.8, -7], [-4.8, -11.2], [-2, -13.3], [2, -13.3], [4.8, -11.2], [6.8, -7], [7.4, 0], [6.8, 6.5]], depth: 1, pos: [0, 0, 16.8], material: 'seat' },
    box([18, 7, 13.5], [0, 10, 21.5], 'body'),
    box([19, 7.8, 1.5], [0, 10, 29], 'body'),
    box([2.6, 0.8, 0.8], [-6, 6.2, 26], 'chrome'),
  ]),
  tub: model([60, 30, 24], { body: porcelain, bowl: { color: '#d8dad8', finish: 'matte' }, chrome }, [
    box([60, 30, 14], [0, 0, 7], 'body'),
    box([60, 3, 7], [0, -13.5, 16.5], 'body'),
    box([60, 3, 7], [0, 13.5, 16.5], 'body'),
    box([4, 24, 7], [28, 0, 16.5], 'body', true),
    box([52, 24, 0.4], [0, 0, 14.2], 'bowl'),
    box([4, 1.4, 1.4], [25, 0, 22], 'chrome'),
    cylinder(0.8, 4, [27.4, 0, 22], 'chrome'),
  ]),
  shower: model([48, 36, 80], { walls: { color: '#e4e3de', finish: 'matte', roughness: 0.35 }, base: porcelain, glass: { color: '#b9d3da', finish: 'glass', opacity: 0.22 }, chrome }, [
    box([48, 36, 4], [0, 0, 2], 'base'),
    box([48, 1, 76], [0, 17.5, 42], 'walls'),
    box([1, 35, 76], [-23.5, -0.5, 42], 'walls'),
    box([0.4, 34, 72], [23.4, -0.5, 40], 'glass'),
    box([24, 0.4, 72], [-11, -17.2, 40], 'glass'),
    box([48, 1, 1], [0, -17.2, 76.5], 'chrome'),
    box([1, 35, 1], [23.4, 0, 76.5], 'chrome'),
    box([1, 1, 73], [1, -17.2, 40], 'chrome'),
    cylinder(0.4, 34, [-16, 16.4, 57], 'chrome'),
    box([0.8, 9, 0.8], [-16, 12.5, 74], 'chrome'),
    cylinder(3.5, 0.8, [-16, 8.5, 73.3], 'chrome'),
  ]),
  mirror: model([30, 1, 36], { frame: darkMetal, mirror: mirrorGlass }, [
    box([30, 0.8, 36], [0, 0.1, 18], 'frame'),
    box([28.4, 0.2, 34.4], [0, -0.4, 18], 'mirror'),
  ]),
  'linen-tower': model([18, 16, 80], { body: paint, fronts: paint, handles: darkMetal, dark: darkMetal }, [
    box([17, 12, 3], [0, 1, 1.5], 'dark'),
    box([18, 14, 77], [0, 1, 41.5], 'body'),
    ...fronts(17.4, -6, 3.4, 30, 1, 'doors'), ...fronts(17.4, -6, 30.2, 79.4, 1, 'doors'),
  ]),
  island: model([72, 36, 36], { top: stone, body: { color: '#3f5a54', finish: 'matte' }, fronts: { color: '#3f5a54', finish: 'matte' }, handles: { color: '#b08d57', finish: 'metal' }, dark: darkMetal }, [
    box([66, 22, 4], [0, 3, 2], 'dark'),
    box([68, 24, 30.5], [0, 3.6, 19.25], 'body'),
    box([72, 36, 1.5], [0, 0, 35.25], 'top'),
    ...fronts(68, -8.4, 4.4, 34.2, 4, 'doors'),
  ]),
  'base-cabinet': model([36, 25, 36], { top: stone, body: paint, fronts: paint, handles: darkMetal, dark: darkMetal },
    cabinet(36, 25, 36, [...fronts(35, -10.1, 28, 34.2, 1, 'drawers'), ...fronts(35, -10.1, 4.4, 27.8, 2, 'doors')])),
  'sink-cabinet': model([36, 25, 44], { top: stone, body: paint, fronts: paint, handles: darkMetal, basin: chrome, bowl: steel, chrome, dark: darkMetal }, [
    ...cabinet(36, 25, 36, fronts(35, -10.1, 4.4, 34.2, 2, 'doors')),
    ...basin(0, 36, 27, 17), ...faucet(0, 9.5, 36),
  ]),
  'wall-cabinet': model([36, 13, 30], { body: paint, fronts: paint, handles: darkMetal }, [
    box([36, 11.4, 30], [0, 0.8, 15], 'body'),
    ...fronts(35.6, -4.9, 0.2, 29.8, 2, 'doors').map((p): Part => ('pos' in p && p.material === 'handles' ? { ...p, pos: [p.pos[0], p.pos[1], 5] } : p)),
  ]),
  fridge: model([36, 30, 70], { body: steel, fronts: { color: '#b3babd', finish: 'metal' }, handles: chrome, dark: darkMetal }, [
    box([36, 26, 68], [0, 2, 36], 'body'),
    box([34, 24, 2], [0, 2, 1], 'dark'),
    box([17.7, 2.6, 43], [9, -12.3, 48], 'fronts', true),
    box([35.6, 2.6, 23], [0, -12.3, 14.2], 'fronts'),
    box([0.9, 1.2, 28], [1.8, -14.2, 46], 'handles', true),
    box([26, 1.2, 0.9], [0, -14.2, 23], 'handles'),
  ]),
  stove: model([30, 27, 40], { body: steel, door: black, handles: chrome, burners: black }, [
    box([30, 24.4, 36], [0, 1.3, 18], 'body'),
    box([28, 1, 19], [0, -11.4, 18.5], 'door'),
    box([28, 1, 5], [0, -11.4, 4], 'body'),
    box([24, 1.2, 1], [0, -12.6, 28.6], 'handles'),
    ...[-7.5, 7.5].flatMap((x) => [-5, 6].map((y) => cylinder(3.6, 0.5, [x, y, 36.2], 'burners'))),
    box([30, 2, 4], [0, 12.4, 38], 'body'),
    ...[-10, -5, 5, 10].map((x): Part => ({ type: 'cylinder', radiusTop: 1, radiusBottom: 1, height: 1.2, pos: [x, -11.4, 32.5], rot: [Math.PI / 2, 0, 0], material: 'handles' })),
  ]),
  'bar-stool': model([17, 18, 38], { seat: cushion, legs: darkMetal }, [
    box([16, 15, 2.5], [0, -0.5, 26], 'seat'),
    box([15, 1.6, 10], [0, 8, 33], 'seat'),
    box([1.1, 1.1, 25], [6.5, -6, 12.5], 'legs', true),
    box([1.1, 1.1, 30], [6.5, 6.8, 15], 'legs', true),
    box([13, 1, 1], [0, -6, 9], 'legs'),
    box([1, 12.5, 1], [6.5, 0.4, 9], 'legs', true),
  ]),
  chair: model([18, 20, 34], { seat: oak, legs: oak }, [
    box([18, 17.5, 1.5], [0, -1.2, 17.5], 'seat'),
    box([1.5, 1.5, 17], [7.8, -8.6, 8.5], 'legs', true),
    box([1.5, 1.5, 34], [7.8, 8.8, 17], 'legs', true),
    box([14.4, 1, 5], [0, 8.8, 30.5], 'seat'),
    box([14.4, 1, 3], [0, 8.8, 23.5], 'seat'),
  ]),
  table: model([60, 30, 30], { top: wood, legs: darkWood }, [
    box([60, 30, 2], [0, 0, 29], 'top'),
    box([3, 3, 28], [26, -11, 14], 'legs', true),
    box([3, 3, 28], [26, 11, 14], 'legs', true),
    box([54, 2, 4], [0, -10, 26], 'legs'),
  ]),
  storage: model([36, 18, 36], { body: darkWood, fronts: wood, handles: steel }, [
    box([1, 17, 36], [17.5, 0.5, 18], 'body', true),
    box([34, 17, 1], [0, 0.5, 35.5], 'body'),
    box([34, 17, 1], [0, 0.5, 0.5], 'body'),
    box([16.7, 0.8, 34], [8.5, -8.4, 18], 'fronts', true),
    box([0.65, 0.6, 4], [1.5, -8.7, 20], 'handles', true),
    box([34, 1, 34], [0, 8.4, 18], 'body'),
  ]),
  washer: model([27, 30, 39], { body: white, ring: chrome, window: { color: '#3c4a52', finish: 'matte', roughness: 0.2 }, dark: darkMetal }, laundry('window')),
  dryer: model([27, 30, 39], { body: white, ring: chrome, door: { color: '#eceae4', finish: 'matte' }, dark: darkMetal }, laundry('door')),
  'utility-sink': model([24, 24, 42], { body: white, bowl: { color: '#b9bcb8', finish: 'matte' }, legs: steel, chrome }, [
    box([24, 24, 12], [0, 0, 28], 'body'),
    box([20, 18, 0.4], [0, -1, 34.1], 'bowl'),
    box([1.5, 1.5, 22], [10, -10, 11], 'legs', true),
    box([1.5, 1.5, 22], [10, 10, 11], 'legs', true),
    ...faucet(0, 10, 34),
  ]),
  shelving: model([48, 18, 72], { shelves: steel, posts: darkMetal, bins: { color: '#5d7480', finish: 'matte' }, boxes: { color: '#b48a5a', finish: 'matte' } }, [
    ...[-7.9, 7.9].map((y) => box([1.4, 1.4, 72], [23.2, y, 36], 'posts', true)),
    ...[4, 21, 38, 55, 71].map((z) => box([46, 17, 1.4], [0, 0, z], 'shelves')),
    box([18, 14, 10], [-11, 0, 9.8], 'bins'), box([18, 14, 10], [10, 0, 9.8], 'bins'),
    box([15, 13, 12], [-13, 0, 27.8], 'boxes'), box([20, 13, 9], [9, 0, 43.3], 'boxes'),
  ]),
  workbench: model([60, 24, 36], { top: wood, legs: darkWood, vise: steel }, [
    box([60, 24, 2.5], [0, 0, 34.75], 'top'),
    ...[-9, 9].map((y) => box([3.5, 3.5, 33.5], [26.5, y, 16.75], 'legs', true)),
    box([52, 20, 1.2], [0, 0, 9], 'legs'),
    box([52, 1.5, 5], [0, -9, 31], 'legs'),
    box([7, 1.6, 4], [-20, -11.2, 32], 'vise'),
  ]),
  stairs: model([36, 130, 104], { treads: oak, risers: paint, sides: paint }, [
    ...Array.from({ length: 13 }, (_, i): Part => box([33, 10, 1.2], [0, -60 + i * 10, 8 * (i + 1) - 0.6], 'treads')),
    ...Array.from({ length: 13 }, (_, i): Part => box([33, 0.8, 6.8], [0, -64.2 + i * 10, 8 * i + 3.4], 'risers')),
    { type: 'extrude', shape: [[-65, 0], [-55, 0], [65, 95], [65, 104], [55, 104], [-65, 9]], depth: 1.4, pos: [17.2, 0, 0], rot: [Math.PI / 2, Math.PI / 2, 0], material: 'sides', mirrorX: true },
  ]),
  furnace: model([24, 28, 60], { steel, dark: darkMetal, white }, [
    box([24, 26, 54], [0, 1, 27], 'steel'),
    box([22, 1, 29], [0, -12.4, 37], 'white'),
    box([22, 1, 20], [0, -12.4, 11.5], 'steel'),
    ...Array.from({ length: 7 }, (_, i) => box([17, 0.6, 0.6], [0, -13, 3 + i * 1.7], 'dark')),
    box([14, 16, 6], [0, 3, 57], 'dark'),
  ]),
  'water-heater': model([22, 22, 60], { white, steel, dark: darkMetal }, [
    cylinder(11, 51, [0, 0, 28.5], 'white'),
    cylinder(10.5, 3, [0, 0, 1.5], 'dark'),
    cylinder(3, 6, [0, 0, 57], 'steel'),
    cylinder(0.65, 4, [-5, 3, 56], 'steel'),
    cylinder(0.65, 4, [5, 3, 56], 'steel'),
    box([5, 1.5, 5], [0, -10, 12], 'dark'),
  ]),
  post: model([6, 6, 96], { steel, dark: darkMetal }, [
    cylinder(1.75, 94, [0, 0, 48], 'steel'),
    box([6, 6, 1], [0, 0, 0.5], 'dark'),
    box([6, 6, 1], [0, 0, 95.5], 'dark'),
  ]),
  panel: model([16, 1, 30], { steel, dark: darkMetal }, [
    box([16, 0.85, 30], [0, 0.075, 15], 'dark'),
    box([15, 0.18, 28.5], [0, -0.385, 15], 'steel'),
    box([0.6, 0.09, 2.8], [5.8, -0.45, 15], 'dark'),
  ]),
  'wall-frame': model([36, 1, 24], {
    frame: darkWood,
    glass: { color: '#394e60', finish: 'glass', opacity: 0.85 },
    backing: darkMetal,
  }, [
    box([36, 0.45, 24], [0, 0.275, 12], 'backing'),
    box([36, 1, 1], [0, 0, 0.5], 'frame'),
    box([36, 1, 1], [0, 0, 23.5], 'frame'),
    box([1, 1, 22], [17.5, 0, 12], 'frame', true),
    box([34, 0.3, 22], [0, -0.18, 12], 'glass'),
  ]),
});

/** Pictures for things drawn as pins or boxes in the room. */
export const PICTURE_MODELS: Readonly<Record<string, DeclarativeModel>> = Object.freeze({
  outlet: model([5, 1, 7], { plate: porcelain, dark: darkMetal }, [
    box([5, 0.5, 7], [0, 0, 3.5], 'plate'),
    ...[2, 5].flatMap((z) => [box([0.35, 0.3, 1], [0.6, -0.3, z], 'dark', true), box([0.5, 0.3, 0.5], [0, -0.3, z - 0.9], 'dark')]),
  ]),
  switch: model([5, 1, 7], { plate: porcelain, dark: { color: '#c4c4c0', finish: 'matte' } }, [
    box([5, 0.5, 7], [0, 0, 3.5], 'plate'),
    { type: 'box', size: [2, 0.7, 4], pos: [0, -0.35, 3.5], rot: [0.12, 0, 0], material: 'dark' },
  ]),
  light: model([14, 14, 12], { shade: { color: '#f4e3b0', finish: 'matte' }, metal: darkMetal }, [
    { type: 'cylinder', radiusTop: 3, radiusBottom: 7, height: 6, radialSegments: 16, pos: [0, 0, 3], material: 'shade' },
    cylinder(0.4, 6, [0, 0, 9], 'metal'), cylinder(2.4, 0.8, [0, 0, 11.6], 'metal'),
  ]),
  drain: model([10, 10, 2], { plate: steel, dark: darkMetal }, [
    { type: 'cylinder', radiusTop: 5, radiusBottom: 5, height: 1, radialSegments: 16, pos: [0, 0, 0.5], material: 'plate' },
    ...[-2.4, -0.8, 0.8, 2.4].map((x) => box([0.7, 6, 0.3], [x, 0, 1.1], 'dark')),
  ]),
  pipe: model([14, 5, 16], { pipe: { color: '#b9754a', finish: 'metal' } }, [
    { type: 'sweep', path: [[-3, 0, 16], [-3, 0, 6], [-1.5, 0, 3], [1.5, 0, 2.2], [7, 0, 2.2]], profile: { radius: 1.8 }, segments: 14, material: 'pipe' },
    cylinder(2.4, 2, [-3, 0, 11], 'pipe'),
  ]),
  soffit: model([40, 16, 16], { body: paint, duct: steel }, [
    box([26, 14, 11], [-7, 0, 8], 'body'), box([14, 10, 7], [13, 0, 8], 'duct'),
  ]),
  'custom-box': model([24, 24, 24], { body: { color: '#c28c43', finish: 'matte' } }, [box([24, 24, 24], [0, 0, 12], 'body')]),
});

export function resolveFixtureModel(models: Readonly<Record<string, ProceduralModel>>, id: string): ProceduralModel | undefined {
  if (Object.hasOwn(models, id)) return models[id];
  return Object.hasOwn(BUILTIN_MODELS, id) ? BUILTIN_MODELS[id] : undefined;
}
