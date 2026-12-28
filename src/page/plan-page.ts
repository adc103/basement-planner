import { floorRegions } from '../core/flooring.js';
import { findRoomFaces, resolveRooms } from '../core/rooms.js';
import type { PlanSession } from '../app/planSession.js';
import { materialTakeoff } from '../core/takeoff.js';
import { FINISH_NAMES, floorName, renderPlanSvg, roomSummaries } from '../core/plan2d.js';

/**
 * The flat page's 2D plan: a dimensioned floor plan, a room list with
 * flooring totals, and print / SVG download. Lives in index.html's
 * #plan-drawer and redraws when the plan changes while it is open.
 */
export function setupPlanPage(session: PlanSession, doc: Document = document): () => void {
  const drawer = doc.getElementById('plan-drawer');
  const svgBox = doc.getElementById('plan-svg');
  const exportsBar = doc.getElementById('plan-exports');
  const takeoffBox = doc.getElementById('plan-takeoff');
  const rooms = doc.getElementById('plan-rooms');
  const printBtn = doc.getElementById('print-plan');
  const svgBtn = doc.getElementById('download-svg');
  if (!drawer || !svgBox || !rooms) return () => {};

  const tab = doc.getElementById('companion-plan');
  let immersed = false;
  let dirty = true;
  const visible = () => !immersed && !doc.hidden && !tab?.hidden;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const render = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    dirty = false;
    const plan = session.store.plan;
    const empty = plan.walls.length === 0;
    if (exportsBar) exportsBar.hidden = empty;
    for (const b of [printBtn, svgBtn]) if (b) (b as HTMLButtonElement).disabled = empty;
    if (empty) {
      rooms.innerHTML = '';
      if (takeoffBox) takeoffBox.innerHTML = '';
      svgBox.innerHTML = `<div class="plan-start">
        <h2>Start with your room</h2>
        <p>Open mixed reality on Quest to use a saved room or draw your first wall.</p>
        <p>Already have a plan? Open <strong>Layouts &amp; files</strong> to import it.</p>
      </div>`;
      return;
    }
    const faces = findRoomFaces(plan);
    const resolved = resolveRooms(plan, faces);
    svgBox.innerHTML = renderPlanSvg(plan, { title: plan.name }, { faces, rooms: resolved }) + LEGEND;
    const list = plan.settings.defaultFloorFinish !== 'none' || plan.settings.defaultFloorMaterialId ? floorRegions(plan, faces, resolved) : roomSummaries(plan, resolved);
    const takeoff = materialTakeoff(plan, resolved, faces);
    const totals = takeoff.flooring;
    const rows = list.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.areaSqFt.toFixed(0)} sq ft</td><td>${esc(floorName(plan, r))}</td></tr>`).join('');
    const totalRows = totals
      .map((t) => `<tr><td>${FINISH_NAMES[t.finish]}</td><td>${t.areaSqFt.toFixed(0)} sq ft</td><td>buy ${t.buySqFt} sq ft (+10%)</td></tr>`)
      .join('');
    if (takeoffBox) takeoffBox.innerHTML = `<h2>Material takeoff</h2><p class="empty">Estimates for planned walls. Drywall counts two faces (one on walls framed against concrete), using 4 × 8 ft sheets with 10% waste.</p>
      <dl class="takeoff"><div><dt>Studs</dt><dd>${takeoff.studs}</dd></div><div><dt>Plates</dt><dd>${Math.ceil(takeoff.plateFeet)} ft</dd></div><div><dt>Drywall</dt><dd>${takeoff.drywallSheets} sheets</dd></div></dl>
      ${takeoff.narrowHallways.length ? `<p><strong>Check hallway clearance</strong></p><ul>${takeoff.narrowHallways.map((hall) => `<li>${esc(hall.name)} · ${hall.clearIn.toFixed(1)} in between wall faces</li>`).join('')}</ul>` : ''}`;
    rooms.innerHTML = list.length
      ? `<table><thead><tr><th>Room</th><th>Area</th><th>Floor</th></tr></thead><tbody>${rows}</tbody></table>` +
        (totals.length ? `<table><thead><tr><th>Flooring</th><th>Area</th><th>To buy</th></tr></thead><tbody>${totalRows}</tbody></table>` : '')
      : '<p class="empty">Choose Add &gt; Room name on your wrist to label an enclosed room.</p>';
  };
  const schedule = () => {
    dirty = true;
    if (timer !== null || !visible()) return;
    timer = setTimeout(() => {
      timer = null;
      if (visible()) render();
    }, 200);
  };

  const onPrint = () => {
    render();
    window.print();
  };
  const onSvg = () => {
    const blob = new Blob([renderPlanSvg(session.store.plan, { title: session.store.plan.name })], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = `basement-plan-${new Date().toISOString().slice(0, 10)}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const refresh = () => { if (dirty && visible()) render(); };
  const enter = () => { immersed = true; };
  const exit = () => { immersed = false; refresh(); };
  const observer = typeof MutationObserver !== 'undefined' && tab ? new MutationObserver(refresh) : null;
  if (tab) observer?.observe(tab, { attributes: true, attributeFilter: ['hidden'] });
  doc.addEventListener?.('visibilitychange', refresh);
  doc.addEventListener?.('planner-xr-start', enter);
  doc.addEventListener?.('planner-xr-end', exit);
  refresh();
  printBtn?.addEventListener('click', onPrint);
  svgBtn?.addEventListener('click', onSvg);
  const unsubscribe = session.store.subscribe(schedule);
  return () => {
    observer?.disconnect();
    doc.removeEventListener?.('visibilitychange', refresh);
    doc.removeEventListener?.('planner-xr-start', enter);
    doc.removeEventListener?.('planner-xr-end', exit);
    printBtn?.removeEventListener('click', onPrint);
    svgBtn?.removeEventListener('click', onSvg);
    unsubscribe();
  };
}

/** What the drawing's marks mean. */
const LEGEND = `<div class="legend">${[
  ['<svg width="28" height="12"><rect x="1" y="2" width="26" height="8" fill="#d7dbe0" stroke="#6b7480" stroke-width="1"/><path d="M4 10 L10 2 M12 10 L18 2 M20 10 L26 2" stroke="#9aa3ae"/></svg>', 'Real wall'],
  ['<svg width="28" height="12"><rect x="1" y="3" width="26" height="6" fill="#2b3440"/></svg>', 'New wall'],
  ['<svg width="28" height="12"><rect x="1" y="2" width="26" height="8" fill="none" stroke="#c0392b" stroke-dasharray="4 3"/></svg>', 'Wall to remove'],
  ['<svg width="28" height="12"><path d="M2 10 L2 2 A8 8 0 0 1 10 10" fill="none" stroke="#2b3440"/></svg>', 'Door'],
  ['<svg width="28" height="12"><line x1="1" y1="6" x2="27" y2="6" stroke="#3d8bff" stroke-width="2"/></svg>', 'Window'],
  ['<svg width="28" height="12"><circle cx="14" cy="6" r="5" fill="#e0a100"/></svg>', 'Pin (outlet, switch...)'],
]
  .map(([icon, name]) => `<span>${icon}${name}</span>`)
  .join('')}</div>`;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
