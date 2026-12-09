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

function model(bounds: Vec, materials: DeclarativeModel['materials'], parts: Part[]): DeclarativeModel {
  return DeclarativeModelSchema.parse({ bounds, materials, parts });
}

export const BUILTIN_MODELS: Readonly<Record<string, DeclarativeModel>> = Object.freeze({
  couch: model([84, 36, 34], { fabric, cushion, wood: darkWood }, [
    box([82, 35, 9], [0, 0, 8], 'fabric'),
    box([9, 36, 25], [37.5, 0, 16], 'fabric', true),
    box([66, 8, 25], [0, 13, 21.5], 'fabric'),
    box([32.5, 25, 6], [16.5, -3, 15.5], 'cushion', true),
    box([32.5, 5, 15], [16.5, 6.5, 24], 'cushion', true),
    box([4, 4, 4], [36, -13, 2], 'wood', true),
    box([4, 4, 4], [36, 13, 2], 'wood', true),
  ]),
  table: model([60, 30, 30], { wood, dark: darkWood }, [
    box([60, 30, 2], [0, 0, 29], 'wood'),
    box([3, 3, 28], [26, -11, 14], 'dark', true),
    box([3, 3, 28], [26, 11, 14], 'dark', true),
    box([54, 2, 4], [0, -10, 26], 'dark'),
  ]),
  storage: model([36, 18, 36], { wood, dark: darkWood, steel }, [
    box([1, 17, 36], [17.5, 0.5, 18], 'dark', true),
    box([34, 17, 1], [0, 0.5, 35.5], 'dark'),
    box([34, 17, 1], [0, 0.5, 0.5], 'dark'),
    box([16.7, 0.8, 34], [8.5, -8.4, 18], 'wood', true),
    box([0.65, 0.6, 4], [1.5, -8.7, 20], 'steel', true),
    box([34, 1, 34], [0, 8.4, 18], 'dark'),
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

export function resolveFixtureModel(models: Readonly<Record<string, ProceduralModel>>, id: string): ProceduralModel | undefined {
  if (Object.hasOwn(models, id)) return models[id];
  return Object.hasOwn(BUILTIN_MODELS, id) ? BUILTIN_MODELS[id] : undefined;
}
