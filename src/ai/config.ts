import { z } from 'zod';

export const AI_CONFIG_KEY = 'bp:ai-config:v1';
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_IMAGE_MODEL='google/gemini-3.1-flash-image-preview';
export const OPENAI_URL = 'https://api.openai.com/v1';
export const AIProviders = z.enum(['demo', 'openrouter', 'openai', 'custom']);
export type AIProvider = z.infer<typeof AIProviders>;

const configSchema = z.object({
  provider: AIProviders,
  apiKey: z.string().trim().max(4096).optional(),
  model: z.string().trim().max(256),
  voiceModel: z.string().trim().max(256).optional(),
  baseUrl: z.string().trim().max(2048),
  imageModel:z.string().trim().max(256).optional(),
  sttModel: z.string().trim().max(256).optional(),
  ttsModel: z.string().trim().max(256).optional(),
  ttsVoice: z.string().trim().max(256).optional(),
});
export type AIConfig = z.infer<typeof configSchema>;
type ConfigStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const MODEL_PRESETS: Record<AIProvider, readonly { id: string; label: string }[]> = {
  demo: [],
  openrouter: [
    { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 mini' },
    { id: '~google/gemini-flash-latest', label: 'Gemini Flash (latest)' },
    { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
  ],
  openai: [
    { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
    { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
  ],
  custom: [
    { id: 'gemma3', label: 'Gemma 3 (Ollama)' },
    { id: 'qwen3-vl', label: 'Qwen3-VL (Ollama)' },
    { id: 'llava', label: 'LLaVA (Ollama)' },
  ],
};

export function defaultAIConfig(provider: AIProvider = 'demo'): AIConfig {
  const urls = { demo: '', openrouter: OPENROUTER_URL, openai: OPENAI_URL, custom: 'http://localhost:11434/v1' };
  return { provider, model: MODEL_PRESETS[provider][0]?.id ?? '', baseUrl: urls[provider],...(provider==='openrouter'?{imageModel:DEFAULT_IMAGE_MODEL}:{}) };
}

function loopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || /^127(?:\.\d+){3}$/.test(hostname) || hostname === '[::1]';
}

function localHost(hostname: string): boolean {
  return loopback(hostname) || hostname.endsWith('.local')
    || /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+(?:\.\d+){1,2}$/.test(hostname);
}

export function normalizeAIConfig(input: unknown): AIConfig {
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) throw new Error('Enter a valid provider, model, and endpoint.');
  const { provider, model, voiceModel, apiKey, baseUrl, sttModel, ttsModel, ttsVoice,imageModel } = parsed.data;
  const voice = { ...(voiceModel ? { voiceModel } : {}), ...(imageModel||provider==='openrouter'?{imageModel:imageModel||DEFAULT_IMAGE_MODEL}:{}), ...(sttModel ? { sttModel } : {}), ...(ttsModel && !(provider === 'openrouter' && ttsModel === 'openai/gpt-4o-mini-tts') ? { ttsModel } : {}), ...(ttsVoice ? { ttsVoice } : {}) };
  if (provider === 'demo') return defaultAIConfig();
  if (!model) throw new Error('Enter the provider’s Model ID.');
  if (apiKey && /[^!-~]/.test(apiKey)) throw new Error('Enter the API key without spaces or line breaks.');
  if (provider !== 'custom') return { ...voice, provider, model, apiKey: apiKey || undefined, baseUrl: defaultAIConfig(provider).baseUrl };
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
  } catch {
    throw new Error('Enter a complete Base URL, including https:// or http:// for a local server.');
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || /\bsk-(?:or-v1-|proj-)?[\w-]{12,}/.test(endpoint.pathname)
    || apiKey && apiKey.length >= 8 && (endpoint.href.includes(apiKey) || endpoint.href.includes(encodeURIComponent(apiKey)))) {
    throw new Error('Use a Base URL without credentials, query parameters, or a fragment.');
  }
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && localHost(endpoint.hostname))) {
    throw new Error('Use HTTPS for a remote endpoint.');
  }
  if (apiKey && endpoint.protocol === 'http:' && !loopback(endpoint.hostname)) throw new Error('Use HTTPS to send an API key over your local network.');
  const url = endpoint.href.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(url)) throw new Error('Enter the Base URL before /chat/completions, for example http://localhost:11434/v1.');
  return { ...voice, provider, model, apiKey: apiKey || undefined, baseUrl: url };
}

export function needsAPIKey(config: AIConfig): boolean {
  return config.provider !== 'demo' && (config.provider !== 'custom' || !localHost(new URL(config.baseUrl).hostname));
}

export function isLiveAI(config: AIConfig): boolean {
  return config.provider !== 'demo' && (!needsAPIKey(config) || !!config.apiKey);
}

function browserStorage(): ConfigStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// Keep encountered credentials in memory so debug output stays redacted even after Clear.
const secrets = new Set<string>();

export function registerAISecret(value?: string): void {
  if (value) {
    secrets.add(value);
    try { secrets.add(encodeURIComponent(value)); } catch { /* an invalid stored key can still be redacted as text */ }
  }
}

export function redactAISecrets(text: string): string {
  let safe = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length >= 8) safe = safe.split(secret).join('[redacted]');
    else {
      const literal = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      safe = safe.replace(new RegExp(`(?<![\\w-])${literal}(?![\\w-])`, 'g'), '[redacted]');
    }
  }
  return safe.replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-(?:or-v1-|proj-)?[\w-]{12,}/g, '[redacted]');
}

export function loadAIConfig(storage = browserStorage()): AIConfig {
  try {
    const raw = storage?.getItem(AI_CONFIG_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as { apiKey?: unknown };
      if (typeof stored?.apiKey === 'string') registerAISecret(stored.apiKey);
      return normalizeAIConfig(stored);
    }
  } catch {
    // Demo remains available if storage is blocked or the saved settings are invalid.
  }
  return defaultAIConfig();
}

export function saveAIConfig(input: AIConfig, storage = browserStorage()): AIConfig {
  const config = normalizeAIConfig(input);
  const previous = loadAIConfig(storage);
  registerAISecret(previous.apiKey);
  registerAISecret(config.apiKey);
  try {
    if (!storage) throw new Error();
    storage.setItem(AI_CONFIG_KEY, JSON.stringify(config));
  } catch {
    throw new Error('This browser could not save AI settings. Check storage permissions and try again.');
  }
  return config;
}

export function voiceModels(config: AIConfig): { sttModel: string; ttsModel: string; ttsVoice: string } {
  const router = config.provider === 'openrouter';
  // Older AI Setup versions persisted an unavailable default even without user customization.
  const legacyRouterModel = router && ['tts-1','openai/tts-1','openai/gpt-4o-mini-tts','google/gemini-2.5-flash-tts'].includes(config.ttsModel ?? '');
  const ttsModel = (legacyRouterModel ? undefined : config.ttsModel)
    || (router ? 'google/gemini-3.8-flash-lite-tts' : 'gpt-4o-mini-tts');
  const legacyRouterStt = router && ['openai/gpt-4o-mini-transcribe','gpt-4o-mini-transcribe','whisper-1'].includes(config.sttModel ?? '');
  return { sttModel: (legacyRouterStt ? undefined : config.sttModel) || (router ? 'openai/gpt-audio-mini' : 'gpt-4o-mini-transcribe'),
    ttsModel, ttsVoice: config.ttsVoice || (router && /^google\/.*-tts$/.test(ttsModel) ? 'Zephyr' : 'alloy') };
}

export function imageModelFor(config:AIConfig):string|undefined{return config.imageModel||(config.provider==='openrouter'?DEFAULT_IMAGE_MODEL:undefined);}
export function canInpaint(config:AIConfig):boolean{return (config.provider==='openrouter'||config.provider==='custom')&&!!imageModelFor(config)&&isLiveAI(config);}
