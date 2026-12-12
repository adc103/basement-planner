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
