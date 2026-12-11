// Session-cached preference; explicitly disabled settings remain respected. Storage is never read in the render loop.
export const SHARP_TEXT_KEY = 'bp:sharp-text-layers';
let sharpText = true;

export function loadSharpTextLayers(storage?: Pick<Storage,'getItem'>): boolean {
  try { sharpText = (storage ?? localStorage).getItem(SHARP_TEXT_KEY) !== 'false'; }
  catch { sharpText = true; }
  return sharpText;
}
export function sharpTextLayersEnabled(): boolean { return sharpText; }
export function setSharpTextLayers(enabled: boolean, storage?: Pick<Storage,'setItem'>): void {
  sharpText = enabled;
  try { (storage ?? localStorage).setItem(SHARP_TEXT_KEY, String(enabled)); } catch {}
}
