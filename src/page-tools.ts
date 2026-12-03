import type { PlanSession } from './app/planSession.js';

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

  exportBtn?.addEventListener('click', onExport);
  importInput?.addEventListener('change', onImport);
  say(session.restored ? 'Restored your saved plan.' : 'New plan.');
  return () => {
    exportBtn?.removeEventListener('click', onExport);
    importInput?.removeEventListener('change', onImport);
  };
}
