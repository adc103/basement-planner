import type { PlanSession } from './app/planSession.js';
import { captureService } from './capture/capture-service.js';
import { buildReport, debugLog } from './app/debug-report.js';
import { devOverlayRequested, devToggle } from './dev-stats.js';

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

  // Frame rate readout: on the page and on the wrist chip in the headset. Remembered.
  const fpsBtn = doc.getElementById('toggle-fps');
  let fpsOn = devOverlayRequested();
  const labelFps = () => fpsBtn && (fpsBtn.textContent = fpsOn ? 'Hide frame rate' : 'Show frame rate');
  labelFps();
  const onFps = () => {
    fpsOn = !fpsOn;
    devToggle.requested = fpsOn;
    try {
      if (fpsOn) localStorage.setItem('bp:dev', '1');
      else localStorage.removeItem('bp:dev');
    } catch {
      /* private mode: still works for this visit */
    }
    labelFps();
  };
  fpsBtn?.addEventListener('click', onFps);

  // Debug report: copy to the clipboard, or download it where copying is blocked.
  const reportBtn = doc.getElementById('copy-report');
  const onReport = async () => {
    const text = buildReport(reportInput(session), { userAgent: navigator.userAgent, url: location.href, version: __APP_VERSION__ });
    try {
      await navigator.clipboard.writeText(text);
      say(`Debug report copied (${debugLog.errors.length} errors). Paste it in a message.`);
    } catch {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const a = doc.createElement('a');
      a.href = url;
      a.download = 'basement-planner-debug.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say('Copying is blocked here, so the report was downloaded instead.');
    }
  };
  reportBtn?.addEventListener('click', onReport);

  exportBtn?.addEventListener('click', onExport);
  importInput?.addEventListener('change', onImport);
  const p = session.store.plan;
  const hasPlan = p.walls.length + p.openings.length + p.rooms.length > 0;
  say(session.restored && hasPlan ? 'Restored your saved plan.' : 'Enter AR, raise your left wrist for the menu, and start with Plan > Import room.');
  return () => {
    unsub();
    captureInput?.removeEventListener('change', onCapture);
    removeBtn?.removeEventListener('click', onRemove);
    exportBtn?.removeEventListener('click', onExport);
    fpsBtn?.removeEventListener('click', onFps);
    reportBtn?.removeEventListener('click', onReport);
    importInput?.removeEventListener('change', onImport);
  };
}

function reportInput(session: PlanSession) {
  const plan = session.store.plan;
  const c = captureService.current;
  const pose = c?.meta.pose;
  return {
    plan: {
      walls: plan.walls.length,
      real: plan.walls.filter((w) => w.kind === 'existing').length,
      removed: plan.walls.filter((w) => w.demolish).length,
      openings: plan.openings.length,
      rooms: plan.rooms.length,
      updatedAt: plan.updatedAt,
    },
    capture: c
      ? `${c.meta.name}, ${(c.meta.bytes / 1e6).toFixed(1)} MB, splat ${c.meta.hasSplat ? 'yes' : 'no'}, ` +
        (pose ? `placed (yaw ${((pose.yaw * 180) / Math.PI).toFixed(1)} deg${c.meta.fit ? `, fit ${(c.meta.fit.rms * 100).toFixed(1)} cm` : ''})` : 'not placed')
      : 'none',
    xr: String(debugLog.live.xrFeatures ?? 'unknown'),
  };
}
