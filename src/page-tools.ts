import {isLiveAI,loadAIConfig} from './ai/config.js';
import {allCaptures,discardCapture,questionsFor} from './capture/photo-diagnostics.js';
import { readUnreadablePlans } from './core/persistence.js';
import type { PlanSession } from './app/planSession.js';
import { scanResolution, scanResolutionFromAddress, setScanResolution } from './capture/splat-settings.js';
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

  const layoutsBtn = doc.getElementById('export-layouts');
  const download = (all: boolean) => {
    let json;
    try { json = all ? session.exportLayouts() : session.exportJson(); }
    catch { return say('Unable to read all layouts. Export the current layout and check browser storage.'); }
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = `basement-${all ? "layouts" : "plan"}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say(all ? 'Layouts exported. Keep the photo scan ZIP separately.' : 'Current layout exported.');
  };

  // A plan the app could not read is kept as raw text for repair.
  const unreadableBtn = doc.getElementById('download-unreadable');
  const unreadable = readUnreadablePlans();
  if (unreadableBtn) unreadableBtn.hidden = !unreadable.length;
  const onUnreadable = () => unreadable.forEach((text, i) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = doc.createElement('a');
    a.href = url;
    a.download = `basement-unreadable-plan-${i + 1}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  unreadableBtn?.addEventListener('click', onUnreadable);

  const onExport = () => download(false);
  const onLayouts = () => download(true);
  layoutsBtn?.addEventListener('click', onLayouts);
  const onImport = async () => {
    const file = importInput?.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const all = JSON.parse(text)?.format === 'basement-layouts';
      if (all && !confirm('Replace the current layout and your saved layouts? Restore previous plan can bring them back.')) return;
      const { saved, backedUp } = session.importJson(text);
      if (all) {
        refreshRestore();
        say('Layouts restored. Import your photo scan separately if needed.');
        return;
      }
      say(
        !saved
          ? `Loaded ${file.name}, but this browser would not save it: export it before closing the page.`
          : backedUp
            ? `Loaded ${file.name}. Undo in AR, or Restore previous plan here, brings the old plan back.`
            : `Loaded ${file.name}. Undo in AR brings the old plan back this session (a copy could not be kept for later).`,
      );
      refreshRestore();
    } catch (e) {
      say(e instanceof Error ? e.message : 'Could not read that file.');
    } finally {
      if (importInput) importInput.value = '';
    }
  };

  // Saving can fail (storage full or blocked): say so where you can act on it.
  const offSave = session.onSaveChange((failed) =>
    say(failed ? 'This browser is not saving your plan (storage full or blocked). Export plan to keep a copy.' : 'Saving again.'),
  );

  // Start over: empty plan and no scan. Confirmed first; the plan comes back with Undo.
  const startBtn = doc.getElementById('start-over');
  const onStartOver = () => {
    const ok = typeof confirm === 'function' ? confirm('Start over? This erases the plan, your saved layouts and the photo scan. Undo in AR restores the active plan only.') : true;
    if (!ok) return;
    const { saved, backedUp, variantsReset } = session.startOver();
    void captureService.remove();
    say(saved && !variantsReset ? 'Plan cleared. This browser could not reset your saved layouts.' : !saved ? 'Started over, but this browser is not saving.' : backedUp ? 'Started over with an empty plan. Restore previous plan brings the old one back (not the scan).' : 'Started over with an empty plan. Undo in AR brings the old one back this session.');
    refreshRestore();
  };
  startBtn?.addEventListener('click', onStartOver);

  // Restore previous plan: the plan kept from before an import, a Start over or a restore.
  const restoreBtn = doc.getElementById('restore-plan') as HTMLButtonElement | null;
  const dialog = doc.getElementById('restore-dialog') as HTMLDialogElement | null;
  const list = doc.getElementById('restore-list');
  const SOURCE_NAMES = { import: 'Before an import', 'start-over': 'Before Start over', restore: 'Before a restore' } as const;
  const refreshRestore = () => {
    if (restoreBtn) restoreBtn.hidden = session.backups().length === 0;
  };
  const onRestoreOpen = () => {
    if (!dialog || !list) return;
    list.replaceChildren();
    for (const b of session.backups()) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      const when = b.savedAt ? new Date(b.savedAt).toLocaleString() : 'date unknown';
      const what = b.plan ? `${b.plan.name}: ${b.plan.walls.length} walls, ${b.plan.rooms.length} rooms` : `Cannot be read (${b.error})`;
      btn.innerHTML = `<b>${SOURCE_NAMES[b.source]}</b><small>${escapeHtml(what)} · ${escapeHtml(when)}</small>`;
      btn.disabled = !b.plan;
      btn.addEventListener('click', () => {
        try {
          const { saved, backedUp } = session.restoreBackup(b.source);
          say(
            !saved
              ? 'Restored, but this browser is not saving: export the plan before closing the page.'
              : backedUp
                ? 'Restored the previous plan. The one you had is kept: Restore previous plan switches back.'
                : 'Restored the previous plan. (The one you had could not be kept; Undo in AR still brings it back this session.)',
          );
        } catch (e) {
          say(e instanceof Error ? e.message : String(e));
        }
        dialog.close();
        refreshRestore();
      });
      list.append(btn);
    }
    if (typeof dialog.showModal === 'function') dialog.showModal();
  };
  const onRestoreCancel = () => dialog?.close();
  restoreBtn?.addEventListener('click', onRestoreOpen);
  doc.getElementById('restore-cancel')?.addEventListener('click', onRestoreCancel);
  refreshRestore();
  // Start over in the headset adds a backup too: check again whenever the plan is replaced.
  const offPlan = session.store.subscribe((_p, reason) => {
    if (reason === 'edit' && session.store.undoLabel?.match(/Start over|Import plan|Restore/)) refreshRestore();
  });

  // File pickers open from real buttons, so they are reachable with the keyboard.
  const pick = (input: HTMLInputElement | null) => () => input?.click();
  const planPick = pick(importInput);
  doc.getElementById('import-plan-btn')?.addEventListener('click', planPick);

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
  // Scan resolution: how sharp the scan is drawn through cuts, against frame rate (see LowResSplats).
  const resolutionRow = doc.getElementById('scan-resolution-row');
  const resolution = doc.getElementById('scan-resolution') as HTMLSelectElement | null;
  if (resolution) {
    resolution.value = String(scanResolution());
    resolution.disabled = scanResolutionFromAddress;
    if (scanResolutionFromAddress) resolution.title = 'Set by ?splat=lowres in the address';
  }
  const onResolution = () => resolution && setScanResolution(Number(resolution.value));
  resolution?.addEventListener('change', onResolution);
  const unsub = captureService.subscribe((c, status) => {
    if (resolutionRow) resolutionRow.hidden = !c;
    say(status);
    if (removeBtn) removeBtn.hidden = !c;
  });
  captureInput?.addEventListener('change', onCapture);
  const capturePick = pick(captureInput);
  doc.getElementById('import-capture-btn')?.addEventListener('click', capturePick);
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
  const report=()=>buildReport(reportInput(session), { userAgent: navigator.userAgent, url: location.href, version: __APP_VERSION__ });
  const zipBtn=doc.getElementById('export-photo-debug') as HTMLButtonElement|null;
  const clearBtn=doc.getElementById('clear-photo-debug');
  const clear=()=>{comparing?.abort();discardCapture();say('Debug captures cleared.');};
  const downloadCapture=async()=>{
    const records=allCaptures(),newest=records.at(-1);
    if(!newest)return say('Take a camera photo in mixed reality first. Stay in this tab.');
    if(!zipBtn||zipBtn.disabled)return;
    zipBtn.disabled=true;
    const count=records.length,shots=count===1?'1 shot':count+' shots';
    say('Preparing the capture ZIP ('+shots+')…');
    try{
      const {exportCaptures}=await import('./capture/photo-export.js');
      const blob=await exportCaptures(records,report(),shot=>{if(count>1)say('Preparing shot '+shot+' of '+count+'…');});
      if(!allCaptures().includes(newest))return;
      const a=doc.createElement('a'),url=URL.createObjectURL(blob);
      const prefix=count===1?'quest-capture-':'quest-captures-'+count+'-';
      a.href=url;a.download=prefix+newest.timestamp.replace(/[:.]/g,'-')+'.zip';
      doc.body.appendChild(a);
      try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
      const unverified=records.filter(r=>!r.frame).length;
      say('Capture ZIP prepared with '+shots+'. Check Downloads.'+(unverified?' '+unverified+' without verified depth.':''));
    }catch{say('Could not create the ZIP. The debug captures are still in memory.');}
    finally{zipBtn.disabled=false;}
  };
  // Asks the saved model about each asked-about shot once per way of giving depth.
  const compareBtn=doc.getElementById('compare-depth') as HTMLButtonElement|null;
  let comparing:AbortController|undefined;
  const compare=async()=>{
    if(!compareBtn||comparing)return;
    const config=loadAIConfig();
    if(!isLiveAI(config))return say('Set up the AI provider first.');
    // Every question about every shot, skipping those already compared cleanly.
    const all=allCaptures().flatMap(r=>r.frame?questionsFor(r.frame).map(question=>(
      {record:r,shot:{photo:r.photo,guide:r.guide,frame:r.frame!,question}})):[]);
    if(!all.length)return say('Take a photo in mixed reality and ask a question about it first.');
    const todo=all.filter(({record,shot})=>!record.comparisons?.some(c=>
      c.question===shot.question&&c.model===config.model&&!c.trials.some(t=>t.error)));
    if(!todo.length)return say('All '+all.length+' questions are already compared. Export the capture ZIP.');
    const run=comparing=new AbortController();
    compareBtn.disabled=true;
    let done=0;
    try{
      const {compareShot}=await import('./ai/depth-compare.js');
      let failed=0;
      for(const {record,shot} of todo){
        const {trials,marked}=await compareShot(config,shot,run.signal,
          method=>say('Comparing question '+(done+1)+' of '+todo.length+': '+method+'…'));
        record.comparisons=[...(record.comparisons??[]).filter(c=>c.question!==shot.question||c.model!==config.model),
          {model:config.model,question:shot.question,trials,marked}];
        failed+=trials.filter(t=>t.error).length;
        done++;
      }
      say('Comparison done for '+done+(done===1?' question':' questions')+(failed?', with '+failed+' failed':'')+'. Export the capture ZIP.');
    }catch{say(run.signal.aborted?'Comparison stopped.':'The comparison stopped after '+done+' of '+todo.length+'. Press it again to continue.');}
    finally{comparing=undefined;compareBtn.disabled=false;}
  };
  compareBtn?.addEventListener('click',compare);
  zipBtn?.addEventListener('click',downloadCapture);
  clearBtn?.addEventListener('click',clear);
  const onReport = async () => {
    const text = report();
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
  if (session.restored && hasPlan) say('Restored your saved plan.');
  return () => {
    unsub();
    captureInput?.removeEventListener('change', onCapture);
    resolution?.removeEventListener('change', onResolution);
    removeBtn?.removeEventListener('click', onRemove);
    layoutsBtn?.removeEventListener('click', onLayouts);
    exportBtn?.removeEventListener('click', onExport);
    unreadableBtn?.removeEventListener('click', onUnreadable);
    fpsBtn?.removeEventListener('click', onFps);
    zipBtn?.removeEventListener('click',downloadCapture);
    compareBtn?.removeEventListener('click',compare);
    comparing?.abort();
    clearBtn?.removeEventListener('click',clear);
    discardCapture();
    reportBtn?.removeEventListener('click', onReport);
    importInput?.removeEventListener('change', onImport);
    startBtn?.removeEventListener('click', onStartOver);
    restoreBtn?.removeEventListener('click', onRestoreOpen);
    doc.getElementById('restore-cancel')?.removeEventListener('click', onRestoreCancel);
    offSave();
    offPlan();
    doc.getElementById('import-plan-btn')?.removeEventListener('click', planPick);
    doc.getElementById('import-capture-btn')?.removeEventListener('click', capturePick);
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

function escapeHtml(t: string): string {
  return t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
