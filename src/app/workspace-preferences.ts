const KEY = 'bp:ai-workspace';

export interface WorkspacePreferences {
  camera: boolean;
  draft: string;
}

export function workspacePreferences(): WorkspacePreferences {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { camera: p?.camera === true, draft: typeof p?.draft === 'string' ? p.draft.slice(0, 500) : '' };
  } catch {
    return { camera: false, draft: '' };
  }
}

export function saveWorkspacePreferences(patch: Partial<WorkspacePreferences>): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...workspacePreferences(), ...patch }));
    return true;
  } catch {
    return false;
  }
}
