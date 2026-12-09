import { loadAIConfig, redactAISecrets } from '../ai/config.js';

const KEY = 'bp:ai-workspace';

export interface WorkspacePreferences {
  camera: boolean;
  voiceReplies: boolean;
  draft: string;
}

export function workspacePreferences(): WorkspacePreferences {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { camera: p?.camera === true, voiceReplies: p?.voiceReplies === true, draft: typeof p?.draft === 'string' ? p.draft.slice(0, 500) : '' };
  } catch {
    return { camera: false, voiceReplies: false, draft: '' };
  }
}

export function saveWorkspacePreferences(patch: Partial<WorkspacePreferences>): boolean {
  try {
    loadAIConfig();
    const next = { ...workspacePreferences(), ...patch };
    localStorage.setItem(KEY, JSON.stringify({
      camera: next.camera,
      voiceReplies: next.voiceReplies,
      draft: redactAISecrets(next.draft).slice(0, 500),
    }));
    return true;
  } catch {
    return false;
  }
}
