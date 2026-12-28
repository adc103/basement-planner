import { z } from 'zod';
import {
  BoxGeometry,
  CylinderGeometry,
  ConeGeometry,
  SphereGeometry,
  TorusGeometry,
  LatheGeometry,
  ExtrudeGeometry,
  TubeGeometry,
  CatmullRomCurve3,
  Vector2,
  Vector3,
  Shape,
  Path,
  Matrix4,
  type BufferGeometry,
} from '@iwsdk/core';
import { MODEL_FINISHES, type ScriptModel } from '../core/proceduralModel.js';
import { sandboxProgram } from './model-sandbox-proxy.js';

const number = z.number().finite().min(-12000).max(12000);
const positive = number.min(0.001);
const segment = (min: number, max: number) => z.number().int().min(min).max(max);
const vec2 = z.tuple([number, number]);
const vec3 = z.tuple([number, number, number]);
const step = z.union([
  z.tuple([z.enum(['moveTo', 'lineTo']), number, number]),
  z.tuple([z.literal('quadraticCurveTo'), number, number, number, number]),
  z.tuple([z.literal('bezierCurveTo'), number, number, number, number, number, number]),
  z.tuple([z.literal('absarc'), number, number, positive, number, number, z.boolean().optional()]),
  z.tuple([z.literal('closePath')]),
]);
const path = z.object({ ops: z.array(step).min(1).max(128) });
const shape = path.extend({ holes: z.array(path).max(4).optional() });
const color = z.union([z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i), z.number().int().min(0).max(0xffffff)]);
const style = z.object({
  color,
  finish: z.enum(MODEL_FINISHES),
  roughness: z.number().min(0).max(1).optional(),
  metalness: z.number().min(0).max(1).optional(),
  opacity: z.number().min(0).max(1).optional(),
  part: z.string().max(64).optional(),
});
const common = { matrix: z.array(number).length(16), style, mirrorX: z.boolean() };
const commandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('box'),
    args: z.tuple([
      positive,
      positive,
      positive,
      segment(1, 16).optional(),
      segment(1, 16).optional(),
      segment(1, 16).optional(),
    ]),
    ...common,
  }),
  z.object({ type: z.literal('roundedBox'), args: z.tuple([positive, positive, positive, positive]), ...common }),
  z.object({
    type: z.literal('cylinder'),
    args: z.tuple([
      number.min(0),
      number.min(0),
      positive,
      segment(3, 48).optional(),
      segment(1, 16).optional(),
      z.boolean().optional(),
      number.optional(),
      number.optional(),
    ]),
    ...common,
  }),
  z.object({
    type: z.literal('cone'),
    args: z.tuple([
      positive,
      positive,
      segment(3, 48).optional(),
      segment(1, 16).optional(),
      z.boolean().optional(),
      number.optional(),
      number.optional(),
    ]),
    ...common,
  }),
  z.object({
    type: z.literal('sphere'),
    args: z.tuple([
      positive,
      segment(3, 48).optional(),
      segment(2, 32).optional(),
      number.optional(),
      number.optional(),
      number.optional(),
      number.optional(),
    ]),
    ...common,
  }),
  z.object({
    type: z.literal('torus'),
    args: z.tuple([positive, positive, segment(3, 32).optional(), segment(3, 64).optional(), number.optional()]),
    ...common,
  }),
  z.object({
    type: z.literal('lathe'),
    args: z.tuple([z.array(vec2).min(2).max(96), segment(3, 48).optional(), number.optional(), number.optional()]),
    ...common,
  }),
  z.object({
    type: z.literal('extrude'),
    args: z.tuple([
      shape,
      z.object({
        depth: positive.optional(),
        steps: segment(1, 8).optional(),
        curveSegments: segment(1, 12).optional(),
        bevelEnabled: z.boolean().optional(),
        bevelThickness: number.min(0).max(12).optional(),
        bevelSize: number.min(0).max(12).optional(),
        bevelSegments: segment(1, 4).optional(),
      }),
    ]),
    ...common,
  }),
  z.object({
    type: z.literal('tube'),
    args: z.tuple([
      z.object({
        points: z.array(vec3).min(2).max(96),
        closed: z.boolean(),
        curveType: z.enum(['centripetal', 'chordal', 'catmullrom']),
        tension: number.min(0).max(1),
      }),
      segment(1, 96).optional(),
      positive.optional(),
      segment(3, 24).optional(),
      z.boolean().optional(),
    ]),
    ...common,
  }),
]);
export type ModelCommand = z.infer<typeof commandSchema>;
export const SCRIPT_TRIANGLE_LIMIT = 25000;
export function validateCommands(input: unknown): ModelCommand[] {
  const commands = z.array(commandSchema).min(1).max(120).parse(input);
  for (const { matrix } of commands) {
    if (
      matrix[3] ||
      matrix[7] ||
      matrix[11] ||
      matrix[15] !== 1 ||
      Math.abs(new Matrix4().fromArray(matrix).determinant()) < 1e-12
    ) {
      throw new Error('Use finite, non-singular affine transforms.');
    }
  }
  return commands;
}

function trace(target: Path, input: z.infer<typeof path>) {
  for (const op of input.ops)
    switch (op[0]) {
      case 'moveTo':
        target.moveTo(op[1], op[2]);
        break;
      case 'lineTo':
        target.lineTo(op[1], op[2]);
        break;
      case 'quadraticCurveTo':
        target.quadraticCurveTo(op[1], op[2], op[3], op[4]);
        break;
      case 'bezierCurveTo':
        target.bezierCurveTo(op[1], op[2], op[3], op[4], op[5], op[6]);
        break;
      case 'absarc':
        target.absarc(op[1], op[2], op[3], op[4], op[5], op[6]);
        break;
      case 'closePath':
        target.closePath();
        break;
    }
}
export function commandGeometry(c: ModelCommand): BufferGeometry {
  switch (c.type) {
    case 'box':
      return new BoxGeometry(c.args[0], c.args[1], c.args[2], c.args[3], c.args[4], c.args[5]);
    case 'roundedBox': {
      const [w, d, h, r0] = c.args,
        r = Math.min(r0, w / 2 - 0.0001, d / 2 - 0.0001, h / 2 - 0.0001);
      const s = new Shape(),
        x = w / 2 - r,
        y = d / 2 - r;
      s.moveTo(-x, -y);
      s.lineTo(x, -y);
      s.lineTo(x, y);
      s.lineTo(-x, y);
      s.closePath();
      return new ExtrudeGeometry(s, {
        depth: h - 2 * r,
        bevelEnabled: true,
        bevelThickness: r,
        bevelSize: r,
        bevelSegments: 3,
        curveSegments: 3,
      }).translate(0, 0, -h / 2 + r);
    }
    case 'cylinder':
      return new CylinderGeometry(...c.args);
    case 'cone':
      return new ConeGeometry(...c.args);
    case 'sphere':
      return new SphereGeometry(...c.args);
    case 'torus':
      return new TorusGeometry(...c.args);
    case 'lathe':
      return new LatheGeometry(
        c.args[0].map((p) => new Vector2(...p)),
        ...(c.args.slice(1) as [number?, number?, number?]),
      );
    case 'extrude': {
      const s = new Shape();
      trace(s, c.args[0]);
      for (const h of c.args[0].holes ?? []) {
        const p = new Path();
        trace(p, h);
        s.holes.push(p);
      }
      // Bound curve tessellation before expensive triangulation.
      const o = c.args[1],
        curves = o.curveSegments ?? 6;
      const vertices = [c.args[0], ...(c.args[0].holes ?? [])].reduce((n, p) => n + p.ops.length * curves * 2, 0);
      if (
        vertices * (2 + 2 * (o.steps ?? 1) + 4 * (o.bevelEnabled === false ? 0 : (o.bevelSegments ?? 3))) >
        SCRIPT_TRIANGLE_LIMIT
      )
        throw new Error('Extrusion exceeds the triangle budget. Simplify curves or bevels.');
      return new ExtrudeGeometry(s, { curveSegments: 6, bevelSegments: 3, ...o });
    }
    case 'tube': {
      const p = c.args[0];
      return new TubeGeometry(
        new CatmullRomCurve3(
          p.points.map((v) => new Vector3(...v)),
          p.closed,
          p.curveType,
          p.tension,
        ),
        c.args[1] ?? 32,
        c.args[2] ?? 1,
        c.args[3] ?? 8,
        c.args[4] ?? false,
      );
    }
  }
}

// The iframe is opaque-origin; scripts run in a killable worker inside it.
// Neither CSP nor sandbox grants same-origin, navigation, network or storage.
export function runSandboxed(program: string, data: unknown, signal: AbortSignal | undefined, timeoutMs: number): Promise<unknown> {
  signal?.throwIfAborted();
  const timeoutError = `Script timed out (${timeoutMs / 1000} seconds).`;
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts');
    frame.hidden = true;
    frame.title = 'Isolated script runner';
    const id = crypto.randomUUID();
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
      frame.remove();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const abort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    const receive = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.origin !== 'null' || e.data?.id !== id) return;
      if (e.data.ready) {
        frame.contentWindow!.postMessage({ id, program, data }, '*');
        return;
      }
      cleanup();
      resolve(e.data.result);
    };
    const timer = setTimeout(() => fail(new Error(timeoutError)), timeoutMs);
    window.addEventListener('message', receive);
    signal?.addEventListener('abort', abort, { once: true });
    frame.srcdoc =
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; worker-src blob:\"><script>" +
      'const id=' +
      JSON.stringify(id) +
      ';const timeoutError=' +
      JSON.stringify(timeoutError) +
      ';const timeoutMs=' +
      JSON.stringify(Math.max(1, timeoutMs - 50)) +
      ';let worker,url,timer;const send=(data)=>parent.postMessage({id,...data},"*");' +
      'function done(result){clearTimeout(timer);worker?.terminate();if(url)URL.revokeObjectURL(url);send({result})}' +
      'addEventListener("message",e=>{if(e.source!==parent||e.data?.id!==id||worker)return;try{url=URL.createObjectURL(new Blob([e.data.program],{type:"text/javascript"}));worker=new Worker(url);worker.onmessage=e=>{try{if(JSON.stringify(e.data).length>400000)throw Error("Script result exceeds the message budget");done(e.data)}catch(error){done({error:String(error.message)})}};worker.onerror=e=>{e.preventDefault();done({error:e.message||"Script failed"})};timer=setTimeout(()=>done({error:timeoutError}),timeoutMs);if(e.data.data!==undefined)worker.postMessage(e.data.data)}catch(e){done({error:String(e.message)})}});send({ready:true});</script>';
    document.body.append(frame);
  });
}

export async function executeModelScript(code: string, signal?: AbortSignal, timeoutMs = 5000): Promise<ModelCommand[]> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5000)
    throw new Error('Invalid model compilation timeout.');
  const result = (await runSandboxed(sandboxProgram(code), undefined, signal, timeoutMs)) as
    | { commands?: unknown; error?: unknown }
    | undefined;
  if (result?.error) throw new Error(String(result.error).slice(0, 400));
  return validateCommands(result?.commands);
}

export let preparedModelRevision = 0;
const prepared = new Map<string, ModelCommand[]>();
const preparedByModel = new WeakMap<ScriptModel, ModelCommand[]>();
const key = (model: ScriptModel) => JSON.stringify([model.bounds, model.code]);
export function preparedCommands(model: ScriptModel): ModelCommand[] | undefined {
  const existing = preparedByModel.get(model);
  if (existing) return existing;
  const commands = prepared.get(key(model));
  if (commands) preparedByModel.set(model, commands);
  return commands;
}
export async function prepareModelScript(model: ScriptModel, signal?: AbortSignal): Promise<ModelCommand[]> {
  let commands = preparedCommands(model);
  if (!commands) commands = await executeModelScript(model.code, signal);
  signal?.throwIfAborted();
  commands = fitToBounds(commands, model.bounds, validateGeometryBudget(commands));
  if (prepared.size >= 32) prepared.delete(prepared.keys().next().value!);
  prepared.set(key(model), commands);
  preparedByModel.set(model, commands);
  preparedModelRevision++;
  return commands;
}
/** Lowest and highest x, y and z a model reaches, before it is mirrored. */
type Extents = { min: [number, number, number]; max: [number, number, number] };
/** How far past its stated size a model may reach and still be fitted to it. */
const OVERSHOOT = 0.25;
/**
 * Detail adds up: piping, handles and bulging cushions reach a little past the size a model says it is. That is
 * squeezed back in, so an item still measures what the plan says. A model that is far off is wrong, not detailed.
 */
export function fitToBounds(commands: ModelCommand[], bounds: ScriptModel['bounds'], { min, max }: Extents): ModelCommand[] {
  const [w, d, h] = bounds, slack = 0.05, reach = Math.max(-min[0], max[0]) * 2, size = [reach, max[1] - min[1], max[2] - min[2]];
  if (reach <= w + slack * 2 && min[1] >= -d / 2 - slack && max[1] <= d / 2 + slack && min[2] >= -slack && max[2] <= h + slack) return commands;
  if (size.some((v, k) => v > bounds[k]! * (1 + OVERSHOOT) + 1)) {
    const got = size.map((v) => v.toFixed(1)).join(' x ');
    throw new Error(`Model geometry is ${got} in (width x depth x height), past its declared width, depth, or height of ${bounds.join(' x ')}. Center X/Y and place the bottom at Z = 0.`);
  }
  // Mirrored parts turn about x = 0, so width only ever scales about it.
  const scale = size.map((v, k) => Math.min(1, bounds[k]! / v));
  const into = (lo: number, hi: number, from: number, to: number) => (lo < from ? from - lo : hi > to ? to - hi : 0);
  const y = into(min[1] * scale[1]!, max[1] * scale[1]!, -d / 2, d / 2), z = into(min[2] * scale[2]!, max[2] * scale[2]!, 0, h);
  const fit = new Matrix4().makeScale(scale[0]!, scale[1]!, scale[2]!).setPosition(0, y, z);
  return commands.map((c) => ({ ...c, matrix: new Matrix4().fromArray(c.matrix).premultiply(fit).toArray() }));
}
export function validateGeometryBudget(commands: readonly ModelCommand[], bounds?: ScriptModel['bounds']): Extents {
  const all: Extents = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  let triangles = 0;
  let outsideBounds = false;
  const tolerance = 0.05;
  const xLimit = (bounds?.[0] ?? Infinity) / 2 + tolerance;
  const yLimit = (bounds?.[1] ?? Infinity) / 2 + tolerance;
  const zLimit = (bounds?.[2] ?? Infinity) + tolerance;
  for (const c of commands) {
    const g = commandGeometry(c);
    try {
      triangles += ((g.index?.count ?? g.getAttribute('position').count) / 3) * (c.mirrorX ? 2 : 1);
      if (triangles > SCRIPT_TRIANGLE_LIMIT)
        throw new Error('Model exceeds 25,000 triangles. Reduce segments or parts.');
      const matrix = new Matrix4().fromArray(c.matrix);
      g.applyMatrix4(matrix);
      g.computeBoundingBox();
      for (const name of ['position', 'normal', 'uv'])
        if (!g.getAttribute(name)?.array.every(Number.isFinite))
          throw new Error('Model geometry contains invalid vertices.');
      const box = g.boundingBox;
      if (!box || [...box.min.toArray(), ...box.max.toArray()].some((n) => !Number.isFinite(n) || Math.abs(n) > 2400))
        throw new Error('Model geometry has non-finite or excessive bounds.');
      box.min.toArray().forEach((v, k) => { all.min[k] = Math.min(all.min[k]!, v); });
      box.max.toArray().forEach((v, k) => { all.max[k] = Math.max(all.max[k]!, v); });
      if (
        bounds &&
        (box.min.x < -xLimit ||
          box.max.x > xLimit ||
          box.min.y < -yLimit ||
          box.max.y > yLimit ||
          box.min.z < -tolerance ||
          box.max.z > zLimit)
      )
        outsideBounds = true;
    } finally {
      g.dispose();
    }
  }
  if (outsideBounds)
    throw new Error(
      'Model geometry exceeds its declared width, depth, or height. Center X/Y and place the bottom at Z = 0.',
    );
  return all;
}
