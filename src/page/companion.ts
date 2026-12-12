import { testConnection } from '../ai/client.js';
import { AIProviders, defaultAIConfig, isLiveAI, loadAIConfig, MODEL_PRESETS, normalizeAIConfig, saveAIConfig, voiceModels, type AIConfig } from '../ai/config.js';
import { completeOpenRouterSignIn, openRouterSignInUrl } from '../ai/openrouter-auth.js';
import type { PlanSession } from '../app/planSession.js';
import { saveWorkspacePreferences, workspacePreferences } from '../app/workspace-preferences.js';
import { parkActiveVariant, VARIANT_LIMIT, variantName, type Variants } from '../app/plan-variants.js';

export { parkActiveVariant, readLayoutVariants } from '../app/plan-variants.js';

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
  setupAIConnection(doc, () => activate('companion-ai'));

  const status = doc.getElementById('companion-feedback');
  if (status && session.loadWarning) status.textContent = session.loadWarning;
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

  let variants = session.readLayoutVariants();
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
    if (session.saveLayoutVariants(state)) return true;
    say('This browser could not save variants. Export a plan backup before switching.');
    refresh();
    return false;
  };
  refresh();
  session.onVariantsChange((state) => {
    variants = state;
    refresh();
  });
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
    const title = variantName(name?.value ?? '');
    if (!title) return say('Enter a name for the new variant.');
    if (variants.list.length >= VARIANT_LIMIT) return say('This browser already has 20 saved variants.');
    if (variants.list.some((item) => item.name.toLowerCase() === title.toLowerCase())) return say('Choose a different variant name.');
    const entry = { id: globalThis.crypto.randomUUID(), name: title, plan: null };
    session.flush();
    if (session.saveFailed) return say('The current plan could not be saved. Export it before duplicating.');
    if (!save({ active: entry.id, list: [...parkActiveVariant(variants, session.store.plan), entry] })) return;
    if (name) name.value = '';
    say(`Created ${title} from the current plan.`);
  });
}

function setupAIConnection(doc: Document, activate: () => void): void {
  const form = doc.querySelector<HTMLFormElement>('#ai-setup-form');
  const provider = doc.querySelector<HTMLSelectElement>('#ai-provider');
  const key = doc.querySelector<HTMLInputElement>('#ai-api-key');
  const model = doc.querySelector<HTMLInputElement>('#ai-model');
  const voiceModel = doc.querySelector<HTMLInputElement>('#ai-voice-model');
  const url = doc.querySelector<HTMLInputElement>('#ai-base-url');
  const image=doc.querySelector<HTMLInputElement>('#ai-image-model');
  const stt = doc.querySelector<HTMLInputElement>('#ai-stt-model');
  const tts = doc.querySelector<HTMLInputElement>('#ai-tts-model');
  const voiceId = doc.querySelector<HTMLInputElement>('#ai-tts-voice');
  const preset = doc.querySelector<HTMLSelectElement>('#ai-model-preset');
  const reveal = doc.querySelector<HTMLButtonElement>('#ai-reveal-key');
  const test = doc.querySelector<HTMLButtonElement>('#ai-test-connection');
  const signIn = doc.querySelector<HTMLButtonElement>('#ai-openrouter-sign-in');
  const status = doc.getElementById('ai-connection-status');
  const win = doc.defaultView;
  if (!form || !provider || !key || !model || !voiceModel || !image || !stt || !tts || !voiceId || !url || !preset || !reveal || !test || !signIn || !status || !win) return;
  let current = loadAIConfig();
  let lastDefaultVoice = '';
  let request: AbortController | null = null;
  const show = (id: string, on: boolean) => {
    const element = doc.getElementById(id);
    if (element) element.hidden = !on;
  };
  const say = (text: string) => { status.textContent = text; };
  const errorText = (error: unknown) => error instanceof Error ? error.message : 'The AI settings could not be used.';
  const maskKey = () => {
    key.type = 'password';
    reveal.textContent = 'Show key';
    reveal.setAttribute('aria-pressed', 'false');
  };
  const render = (config: AIConfig) => {
    provider.value = config.provider;
    key.value = config.apiKey ?? '';
    key.placeholder = config.provider === 'custom' ? 'Optional for local servers' : '';
    model.value = config.model;
    voiceModel.value = config.voiceModel ?? '';
    const voice = voiceModels(config);
    stt.value = voice.sttModel;
    image.value=config.imageModel??'';
    tts.value = voice.ttsModel;
    voiceId.value = voice.ttsVoice;
    lastDefaultVoice = voiceModels({ ...config, ttsVoice: undefined }).ttsVoice;
    url.value = config.baseUrl;
    maskKey();
    const options = [{ id: '', label: 'Custom model ID' }, ...MODEL_PRESETS[config.provider]];
    preset.replaceChildren(...options.map(({ id, label }) => {
      const option = doc.createElement('option');
      option.value = id;
      option.textContent = label;
      return option;
    }));
    preset.value = MODEL_PRESETS[config.provider].some((option) => option.id === config.model) ? config.model : '';
    show('ai-openrouter', config.provider === 'openrouter');
    show('ai-custom-endpoint', config.provider === 'custom');
    show('ai-live-settings', config.provider !== 'demo');
    test.hidden = config.provider === 'demo';
  };
  const cancelTest = () => {
    request?.abort();
    request = null;
    test.disabled = false;
  };
  const draft = (): AIConfig => {
    const next = normalizeAIConfig({ provider: provider.value, apiKey: key.value, model: model.value, voiceModel: voiceModel.value, baseUrl: url.value, imageModel:image.value, sttModel: stt.value, ttsModel: tts.value, ttsVoice: voiceId.value });
    if (next.provider === 'custom' && current.provider === 'custom' && next.baseUrl !== current.baseUrl && next.apiKey === current.apiKey) {
      return { ...next, apiKey: undefined };
    }
    return next;
  };
  const savedStatus = () => {
    if (current.provider === 'demo') return 'Local demo is active.';
    return isLiveAI(current) ? 'AI settings saved. Ask AI will use this provider.' : 'AI settings saved. Add an API key to turn on live requests.';
  };
  render(current);
  provider.addEventListener('change', () => {
    cancelTest();
    const choice = AIProviders.parse(provider.value);
    render(choice === current.provider ? current : defaultAIConfig(choice));
    say('Save AI settings to use this configuration in the headset.');
  });
  for (const field of [url, model, voiceModel, key, image, stt, tts, voiceId]) field.addEventListener('input', () => {
    cancelTest();
    if (field === model && preset.value !== model.value) preset.value = '';
    if (field === tts) {
      const nextDefault = voiceModels({ ...defaultAIConfig(AIProviders.parse(provider.value)), ttsModel: tts.value }).ttsVoice;
      if (!voiceId.value || voiceId.value === lastDefaultVoice) voiceId.value = nextDefault;
      lastDefaultVoice = nextDefault;
    }
  });
  url.addEventListener('change', () => {
    if (current.provider === 'custom' && key.value && key.value === current.apiKey
      && url.value.trim().replace(/\/+$/, '') !== current.baseUrl) {
      key.value = '';
      maskKey();
      say('Base URL changed. Enter a key for the new endpoint if it requires one.');
    }
  });
  preset.addEventListener('change', () => {
    cancelTest();
    if (preset.value) model.value = preset.value;
    else model.focus();
  });
  reveal.addEventListener('click', () => {
    if (key.type === 'text') return maskKey();
    key.type = 'text';
    reveal.textContent = 'Hide key';
    reveal.setAttribute('aria-pressed', 'true');
  });
  doc.getElementById('ai-clear-key')?.addEventListener('click', () => {
    cancelTest();
    const visibleKey = key.value;
    try {
      if (current.provider === provider.value) current = saveAIConfig({ ...current, apiKey: undefined });
      key.value = '';
      maskKey();
      say(current.provider === provider.value ? 'API key cleared.' : 'Key entry cleared. Save AI settings to switch providers.');
    } catch (error) {
      key.value = visibleKey;
      say(errorText(error));
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    cancelTest();
    try {
      current = saveAIConfig(draft());
      render(current);
      say(savedStatus());
    } catch (error) {
      say(errorText(error));
    }
  });
  test.addEventListener('click', () => {
    cancelTest();
    const controller = new AbortController();
    request = controller;
    test.disabled = true;
    say('Testing connection…');
    void Promise.resolve().then(() => testConnection(draft(), controller.signal)).then(() => {
      if (request === controller) say('Connection worked. Save AI settings to use this configuration in the headset.');
    }).catch((error: unknown) => {
      if (request === controller) say(errorText(error));
    }).finally(() => {
      if (request === controller) cancelTest();
    });
  });
  signIn.addEventListener('click', () => {
    signIn.disabled = true;
    say('Opening OpenRouter…');
    void Promise.resolve().then(async () => {
      const config = draft();
      const link = await openRouterSignInUrl(win.location.href, win.sessionStorage, { model: config.model,voiceModel: config.voiceModel,imageModel:config.imageModel, sttModel: config.sttModel, ttsModel: config.ttsModel, ttsVoice: config.ttsVoice });
      win.location.assign(link);
    }).catch(() => {
      say('Could not start OpenRouter sign-in. Check that this browser can save site data, or enter an API key.');
      signIn.disabled = false;
    });
  });
  if (new URL(win.location.href).searchParams.has('code')) {
    activate();
    say('Finishing OpenRouter sign-in…');
    for (const control of [provider, key, model, url, stt, tts, voiceId, preset, test, signIn, doc.querySelector<HTMLButtonElement>('#ai-save-config')]) {
      if (control) control.disabled = true;
    }
    let session: Storage | null = null;
    let storage: Storage | null = null;
    try { session = win.sessionStorage; } catch { /* callback still strips the code */ }
    try { storage = win.localStorage; } catch { /* callback still strips the code */ }
    void completeOpenRouterSignIn({
      url: win.location.href, replace: (cleaned) => win.history.replaceState(win.history.state, '', cleaned), session, storage,
    }).then(() => {
      current = loadAIConfig();
      render(current);
      say('OpenRouter is connected. Ask AI is ready.');
    }).catch((error: unknown) => say(errorText(error))).finally(() => {
      for (const control of [provider, key, model, url, stt, tts, voiceId, preset, test, signIn, doc.querySelector<HTMLButtonElement>('#ai-save-config')]) {
        if (control) control.disabled = false;
      }
    });
  }
}
