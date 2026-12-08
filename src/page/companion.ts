import type { PlanSession } from '../app/planSession.js';
import { saveWorkspacePreferences, workspacePreferences } from '../app/workspace-preferences.js';
import { parsePlan, type Plan } from '../core/plan.js';

const VARIANTS_KEY = 'bp:plan-variants:v1';
type Variant = { id: string; name: string; plan: Plan | null };
type Variants = { active: string; list: Variant[] };

export function readLayoutVariants(raw: string | null): Variants {
  const initial = { active: 'original', list: [{ id: 'original', name: 'Original', plan: null }] };
  try {
    const saved = JSON.parse(raw ?? 'null') as Variants | null;
    if (!saved || !Array.isArray(saved.list) || saved.list.length > 20) return initial;
    const list = saved.list
      .filter((entry) => typeof entry?.id === 'string' && typeof entry.name === 'string')
      // The active plan lives in bp:plan:v2. Older variant records may carry a stale copy.
      .map((entry) => ({ id: entry.id, name: entry.name.slice(0, 40), plan: entry.id === saved.active ? null : parsePlan(entry.plan) }));
    if (new Set(list.map((item) => item.id)).size !== list.length) return initial;
    return list.some((item) => item.id === saved.active) ? { active: saved.active, list } : initial;
  } catch {
    return initial;
  }
}

/** Snapshot the latest saved plan only when parking the active layout. */
export function parkActiveVariant(state: Variants, plan: Plan): Variant[] {
  return state.list.map((item) => item.id === state.active ? { ...item, plan } : item);
}

export function setupCompanion(session: PlanSession, doc: Document = document): void {
  const tabs = [...doc.querySelectorAll<HTMLButtonElement>('[data-companion-tab]')];
  function activate(id: string, focus = false) {
    for (const tab of tabs) {
      const panel = doc.getElementById(tab.dataset.companionTab ?? '');
      const active = panel?.id === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      if (panel) panel.hidden = !active;
      if (active && focus) tab.focus();
    }
    const drawer = doc.getElementById('plan-drawer');
    if (id === 'companion-plan' && drawer?.hidden) doc.getElementById('show-plan')?.click();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => activate(tab.dataset.companionTab ?? ''));
    tab.addEventListener('keydown', (event) => {
      const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!offset && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(i + offset + tabs.length) % tabs.length];
      if (next) activate(next.dataset.companionTab ?? '', true);
    });
  });
  activate('companion-plan');

  const status = doc.getElementById('companion-feedback');
  const say = (message: string) => { if (status) status.textContent = message; };
  const camera = doc.getElementById('ai-camera') as HTMLInputElement | null;
  const draft = doc.getElementById('ai-draft') as HTMLTextAreaElement | null;
  const prefs = workspacePreferences();
  if (camera) {
    camera.checked = prefs.camera;
    camera.addEventListener('change', () => {
      if (saveWorkspacePreferences({ camera: camera.checked })) say(camera.checked ? 'Camera input enabled for on-demand captures.' : 'Camera input disabled.');
      else {
        camera.checked = workspacePreferences().camera;
        say('This browser could not save the setting.');
      }
    });
  }
  if (draft) draft.value = prefs.draft;
  doc.getElementById('ai-save-draft')?.addEventListener('click', () => {
    say(saveWorkspacePreferences({ draft: draft?.value.trim() ?? '' }) ? 'Draft is ready in Ask AI on this browser.' : 'This browser could not save the draft.');
  });

  let savedVariants: string | null = null;
  try {
    savedVariants = localStorage.getItem(VARIANTS_KEY);
  } catch {
    // Planning can continue if browser storage is unavailable.
  }
  let variants = readLayoutVariants(savedVariants);
  const picker = doc.getElementById('variant-picker') as HTMLSelectElement | null;
  const name = doc.getElementById('variant-name') as HTMLInputElement | null;
  const refresh = () => {
    if (!picker) return;
    picker.replaceChildren(...variants.list.map((item) => {
      const option = doc.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      option.selected = item.id === variants.active;
      return option;
    }));
  };
  const save = (state: Variants): boolean => {
    try {
      localStorage.setItem(VARIANTS_KEY, JSON.stringify(state));
    } catch {
      say('This browser could not save variants. Export a plan backup before switching.');
      refresh();
      return false;
    }
    variants = state;
    refresh();
    return true;
  };
  refresh();
  picker?.addEventListener('change', () => {
    const next = variants.list.find((item) => item.id === picker.value);
    if (!next?.plan || next.id === variants.active) return;
    const previous = variants;
    const oldPlan = session.store.plan;
    session.flush();
    if (session.saveFailed) {
      refresh();
      return say('The current plan could not be saved. Export it before switching.');
    }
    const list = parkActiveVariant(variants, oldPlan).map((item) => item.id === next.id ? { ...item, plan: null } : item);
    if (!save({ active: next.id, list })) return;
    session.store.load(next.plan);
    session.flush();
    if (session.saveFailed) {
      session.store.load(oldPlan);
      session.flush();
      save(previous);
      return say('The new variant could not be saved. The previous plan is still open.');
    }
    session.review.discard();
    say(`Opened ${next.name}.`);
  });
  doc.getElementById('variant-copy')?.addEventListener('click', () => {
    const title = name?.value.trim();
    if (!title) return say('Enter a name for the new variant.');
    if (variants.list.length >= 20) return say('This browser already has 20 saved variants.');
    if (variants.list.some((item) => item.name.toLowerCase() === title.toLowerCase())) return say('Choose a different variant name.');
    const entry = { id: globalThis.crypto.randomUUID(), name: title, plan: null };
    session.flush();
    if (session.saveFailed) return say('The current plan could not be saved. Export it before duplicating.');
    if (!save({ active: entry.id, list: [...parkActiveVariant(variants, session.store.plan), entry] })) return;
    if (name) name.value = '';
    say(`Created ${title} from the current plan.`);
  });
}
