import { readTexture } from '../capture/depth-readback.js';
import type { RawDepth } from './depth-decode.js';

interface GpuDepth {
  texture: WebGLTexture; textureType?: string; imageIndex?: number; projectionMatrix?: Float32Array; transform?: XRRigidTransform;
  depthNear?: number; depthFar?: number; width: number; height: number; normDepthBufferFromNormView: XRRigidTransform; rawValueToMeters: number;
}
export interface DepthBinding { getDepthInformation?: (view: XRView) => GpuDepth | null }

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const good = (m: ArrayLike<number> | undefined) => m?.length === 16 && Array.from(m).every(Number.isFinite);

/** Any distance past a meter: a depth buffer never goes past 1. */
function beyondOne(rgba: Uint8Array): boolean {
  let n = 0;
  for (let k = 0; k < rgba.length; k += 4) if (rgba[k]! + 256 * rgba[k + 1]! > 1010 && ++n > 20) return true;
  return false;
}

/** What the headset says about its depth, for the recording. */
export const depthReport: Record<string, unknown> = {};

/** Copy this frame's depth out. Call inside the frame; the pixels arrive a moment later. Null when there is none. */
export function takeDepth(g: WebGL2RenderingContext, session: XRSession, frame: XRFrame, view: XRView, binding: DepthBinding | null, size = 160): Promise<RawDepth> | null {
  const mode = session.depthUsage, format = session.depthDataFormat as string;
  const base = { projection: Array.from(view.projectionMatrix), pose: Array.from(view.transform.matrix) };
  if (mode === 'cpu-optimized') {
    const info = frame.getDepthInformation?.(view) as (XRCPUDepthInformation & { data: ArrayBuffer }) | null | undefined;
    if (!info) return null;
    Object.assign(depthReport, { mode, format, width: info.width, height: info.height, scale: info.rawValueToMeters });
    const src = format === 'float32' ? new Float32Array(info.data) : new Uint16Array(info.data);
    const m = info.normDepthBufferFromNormView.matrix, w = Math.min(size, info.width), h = Math.min(size, info.height), rgba = new Uint8Array(w * h * 4);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const u = (c + 0.5) / w, v = (r + 0.5) / h;
      const x = Math.floor((m[0]! * u + m[4]! * v + m[12]!) * info.width), y = Math.floor((m[1]! * u + m[5]! * v + m[13]!) * info.height);
      if (x < 0 || y < 0 || x >= info.width || y >= info.height) continue;
      const mm = Math.round(src[y * info.width + x]! * info.rawValueToMeters * 1000), k = (r * w + c) * 4;
      if (mm > 0 && mm < 15000) { rgba[k] = mm & 255; rgba[k + 1] = mm >> 8; }
    }
    return Promise.resolve({ width: w, height: h, rgba, ...base, calibration: { mode, format, nativeWidth:info.width, nativeHeight:info.height, scale:info.rawValueToMeters, bufferFromView:Array.from(m), view:{...base,pose:[...base.pose]}, eye:view.eye }, buffer: false, near: 0, far: 0 });
  }
  const info = binding?.getDepthInformation?.(view);
  if (!info) return null;
  const array = info.textureType === 'texture-array';
  // With no scale given, the values may be a depth buffer's (0 near to 1 far) or already meters: the picture tells.
  const unscaled = array && info.rawValueToMeters === 1;
  // The sensor can have its own place and field of view, apart from the eye's.
  const own = good(info.projectionMatrix) && good(info.transform?.matrix) && info.projectionMatrix![0]! > 0;
  const near = info.depthNear || session.renderState.depthNear, far = info.depthFar || session.renderState.depthFar;
  Object.assign(depthReport, { mode, format, textureType: info.textureType, layer: info.imageIndex, width: info.width, height: info.height, scale: info.rawValueToMeters,
    near, far: String(far), own, unscaled, bufferFromView: Array.from(info.normDepthBufferFromNormView.matrix) });
  const w = Math.min(size, info.width), h = Math.min(size, info.height);
  // XR data belongs to the capture frame. Snapshot it before async GPU readback.
  const geometry = own ? { projection: Array.from(info.projectionMatrix!), pose: Array.from(info.transform!.matrix) } : base;
  const calibration={mode,format,nativeWidth:info.width,nativeHeight:info.height,scale:info.rawValueToMeters,textureType:info.textureType,layer:info.imageIndex,own,unscaled,bufferFromView:Array.from(info.normDepthBufferFromNormView.matrix),view:{...base,pose:[...base.pose]},eye:view.eye};
  return readTexture(g, info.texture, w, h, new AbortController().signal, {
    matrix: own ? IDENTITY : info.normDepthBufferFromNormView.matrix as Float32Array, scale: info.rawValueToMeters,
    integer: format === 'unsigned-short' && !unscaled, normalized: unscaled, array, layer: info.imageIndex ?? 0,
  }).then((rgba) => {
    const buffer = unscaled && !beyondOne(rgba);
    depthReport.buffer = buffer;
    return { width: w, height: h, rgba, ...geometry, calibration, buffer, near, far };
  });
}
