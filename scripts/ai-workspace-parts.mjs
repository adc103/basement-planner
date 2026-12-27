// Each part has its own cold plan, provider stub and XR session. CI schedules
// them independently; direct invocation of ai-workspace.mjs runs them all.
export const aiWorkspaceParts = ['conversation', 'reasoning', 'artifacts', 'materials', 'colors', 'hidden', 'layout', 'camera', 'camera-monitor', 'attachments', 'workspace-grip', 'voice-camera', 'surfaces', 'surface-review', 'couch-move'];
