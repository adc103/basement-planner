import type { PlanSession } from './app/planSession.js';
import { captureService } from './capture/capture-service.js';

/**
 * Flat-page controls: back up the plan to a file and restore it. The toolbar
 * markup lives in index.html; this only wires it up.
 */
export function setupPageTools(session: PlanSession, doc: Document = document): () => void {
  const exportBtn = doc.getElementById('export-plan');
  const importInput = doc.getElementById('import-plan') as HTMLInputElement | null;
  const status = doc.getElementById('page-status');
  const say = (text: string) => {
    if (status) status.textContent = text;
  };

  const onExport = () => {
    const blob = new Blob([session.exportJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = `basement-plan-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Plan exported.');
  };

  const onImport = async () => {
    const file = importInput?.files?.[0];
    if (!file) return;
    try {
      session.importJson(await file.text());
      say(`Loaded ${file.name}.`);
    } catch (e) {
      say(e instanceof Error ? e.message : 'Could not read that file.');
    } finally {
      if (importInput) importInput.value = '';
    }
  };

  // Capture import (a Hyperscape export ZIP): optional, unlocks the scan features.
  const captureInput = doc.getElementById('import-capture') as HTMLInputElement | null;
  const removeBtn = doc.getElementById('remove-capture') as HTMLButtonElement | null;
  const onCapture = async () => {
    const file = captureInput?.files?.[0];
    if (!file) return;
    try {
      await captureService.importZip(new Uint8Array(await file.arrayBuffer()), file.name);
    } finally {
      if (captureInput) captureInput.value = '';
    }
  };
  const onRemove = () => void captureService.remove();
  const unsub = captureService.subscribe((c, status) => {
    say(status);
    if (removeBtn) removeBtn.hidden = !c;
  });
  captureInput?.addEventListener('change', onCapture);
  removeBtn?.addEventListener('click', onRemove);

  exportBtn?.addEventListener('click', onExport);
  importInput?.addEventListener('change', onImport);
  say(session.restored ? 'Restored your saved plan.' : 'New plan.');
  return () => {
    unsub();
    captureInput?.removeEventListener('change', onCapture);
    removeBtn?.removeEventListener('click', onRemove);
    exportBtn?.removeEventListener('click', onExport);
    importInput?.removeEventListener('change', onImport);
  };
}
