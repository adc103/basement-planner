import type { PlanSession } from '../app/planSession.js';
import { saveWorkspacePreferences, workspacePreferences } from '../app/workspace-preferences.js';
import { parsePlan, type Plan } from '../core/plan.js';

const VARIANTS_KEY = 'bp:plan-variants:v1';
type Variant = { id: string; name: string; plan: Plan };
type Variants = { active: string; list: Variant[] };

function loadVariants(plan: Plan): Variants {
  const initial = { active: 'original', list: [{ id: 'original', name: 'Original', plan }] };
  try {
    const saved = JSON.parse(localStorage.getItem(VARIANTS_KEY) ?? 'null') as Variants | null;
    if (!saved || !Array.isArray(saved.list) || saved.list.length > 20) return initial;
    const list = saved.list.filter((entry) => typeof entry?.id === 'string' && typeof entry.name === 'string')
      .map((entry) => ({ ...entry, name: entry.name.slice(0, 40), plan: parsePlan(entry.plan) }));
    return list.some((item) => item.id === saved.active) ? { active: saved.active, list } : initial;
  } catch {
    return initial;
  }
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

  let variants = loadVariants(session.store.plan);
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
  const snapshot = () => variants.list.map((item) => item.id === variants.active ? { ...item, plan: session.store.plan } : item);
  refresh();
  picker?.addEventListener('change', () => {
    const next = variants.list.find((item) => item.id === picker.value);
    if (!next || next.id === variants.active || !save({ active: next.id, list: snapshot() })) return;
    session.review.discard();
    session.store.load(next.plan);
    session.flush();
    say(`Opened ${next.name}.`);
  });
  doc.getElementById('variant-copy')?.addEventListener('click', () => {
    const title = name?.value.trim();
    if (!title) return say('Enter a name for the new variant.');
    if (variants.list.length >= 20) return say('This browser already has 20 saved variants.');
    if (variants.list.some((item) => item.name.toLowerCase() === title.toLowerCase())) return say('Choose a different variant name.');
    const entry = { id: globalThis.crypto.randomUUID(), name: title, plan: session.store.plan };
    if (!save({ active: entry.id, list: [...snapshot(), entry] })) return;
    if (name) name.value = '';
    say(`Created ${title} from the current plan.`);
  });
}
