import { loadAIConfig, redactAISecrets } from '../ai/config.js';

export const DRAFT_LIMIT = 8000;
const KEY = 'bp:ai-workspace';

export interface WorkspacePreferences {
  camera: boolean;
  compact: boolean;
  voiceReplies: boolean;
  draft: string;
}

export function workspacePreferences(): WorkspacePreferences {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { compact: p?.compact === true, camera: p?.camera === true, voiceReplies: p?.voiceReplies === true, draft: typeof p?.draft === 'string' ? p.draft.slice(0, DRAFT_LIMIT) : '' };
  } catch {
    return { compact: false, camera: false, voiceReplies: false, draft: '' };
  }
}

export function saveWorkspacePreferences(patch: Partial<WorkspacePreferences>): boolean {
  try {
    loadAIConfig();
    const next = { ...workspacePreferences(), ...patch };
    localStorage.setItem(KEY, JSON.stringify({
      camera: next.camera,
      compact: next.compact,
      voiceReplies: next.voiceReplies,
      draft: redactAISecrets(next.draft).slice(0, DRAFT_LIMIT),
    }));
    return true;
  } catch {
    return false;
  }
}

export const SCENE_BRIGHTNESS_KEY = 'bp:scene-brightness';
export const SCENE_BRIGHTNESS_STEP = .15;
export function clampSceneBrightness(value: number): number {
  return Number.isFinite(value) ? Math.round(Math.max(.5,Math.min(1.5,value))*100)/100 : 1;
}
export function readSceneBrightness(storage?: Pick<Storage,'getItem'>): number {
  try { const raw=(storage??localStorage).getItem(SCENE_BRIGHTNESS_KEY);return raw===null||raw.trim()===''?1:clampSceneBrightness(Number(raw)); }
  catch { return 1; }
}
let brightness: number | undefined;
/** Cached after the first read, so XR updates never access storage. */
export function sceneBrightness(): number { return brightness ??= readSceneBrightness(); }
export function saveSceneBrightness(value: number, storage?: Pick<Storage,'setItem'>): boolean {
  const next=clampSceneBrightness(value);
  brightness=next;
  try { (storage??localStorage).setItem(SCENE_BRIGHTNESS_KEY,String(next));return true; }
  catch { return false; }
}
