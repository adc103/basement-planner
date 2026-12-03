import type { PlanSession } from '../app/planSession.js';
import { finishTotals } from '../core/flooring.js';
import { FINISH_NAMES, renderPlanSvg, roomSummaries } from '../core/plan2d.js';

/**
 * The flat page's 2D plan: a dimensioned floor plan, a room list with
 * flooring totals, and print / SVG download. Lives in index.html's
 * #plan-drawer and redraws when the plan changes while it is open.
 */
export function setupPlanPage(session: PlanSession, doc: Document = document): () => void {
  const drawer = doc.getElementById('plan-drawer');
  const toggle = doc.getElementById('show-plan');
  const svgBox = doc.getElementById('plan-svg');
  const rooms = doc.getElementById('plan-rooms');
  const printBtn = doc.getElementById('print-plan');
  const svgBtn = doc.getElementById('download-svg');
  if (!drawer || !svgBox || !rooms) return () => {};

  let timer: ReturnType<typeof setTimeout> | null = null;
  const render = () => {
    timer = null;
    const plan = session.store.plan;
    svgBox.innerHTML = plan.walls.length
      ? renderPlanSvg(plan, { title: plan.name })
      : '<p class="empty">No walls yet. Enter AR and draw some with the Walls tool.</p>';
    const list = roomSummaries(plan);
    const totals = finishTotals(list);
    const rows = list.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.areaSqFt.toFixed(0)} sq ft</td><td>${FINISH_NAMES[r.finish]}</td></tr>`).join('');
    const totalRows = totals
      .map((t) => `<tr><td>${FINISH_NAMES[t.finish]}</td><td>${t.areaSqFt.toFixed(0)} sq ft</td><td>buy ${t.buySqFt} sq ft (+10%)</td></tr>`)
      .join('');
    rooms.innerHTML = list.length
      ? `<table><thead><tr><th>Room</th><th>Area</th><th>Floor</th></tr></thead><tbody>${rows}</tbody></table>` +
        (totals.length ? `<table><thead><tr><th>Flooring</th><th>Area</th><th>To buy</th></tr></thead><tbody>${totalRows}</tbody></table>` : '')
      : '<p class="empty">No rooms named yet. Use the Rooms tool in AR.</p>';
  };
  const schedule = () => {
    if (drawer.hidden || timer) return;
    timer = setTimeout(render, 200);
  };

  const onToggle = () => {
    drawer.hidden = !drawer.hidden;
    if (toggle) toggle.textContent = drawer.hidden ? 'Show 2D plan' : 'Hide 2D plan';
    if (!drawer.hidden) render();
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

  toggle?.addEventListener('click', onToggle);
  printBtn?.addEventListener('click', onPrint);
  svgBtn?.addEventListener('click', onSvg);
  const unsubscribe = session.store.subscribe(schedule);
  return () => {
    toggle?.removeEventListener('click', onToggle);
    printBtn?.removeEventListener('click', onPrint);
    svgBtn?.removeEventListener('click', onSvg);
    unsubscribe();
  };
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
