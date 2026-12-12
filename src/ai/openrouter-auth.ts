import { z } from 'zod';
import { defaultAIConfig, loadAIConfig, OPENROUTER_URL, registerAISecret, saveAIConfig } from './config.js';

const AUTH_URL = 'https://openrouter.ai/auth';
export const OPENROUTER_PKCE_KEY = 'bp:openrouter-pkce:v1';
const pendingSchema = z.object({
  verifier: z.string().regex(/^[\w~-]{43,128}$/),
  state: z.string().min(32),
  model: z.string().min(1).max(256).optional(),
  sttModel: z.string().min(1).max(256).optional(),
  ttsModel: z.string().min(1).max(256).optional(),
  imageModel:z.string().min(1).max(256).optional(),
  voiceModel: z.string().min(1).max(256).optional(),
  ttsVoice: z.string().min(1).max(256).optional(),
});
const keySchema = z.object({ key: z.string().trim().min(1) });

type SignInStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type SignInNavigation = { url: string; replace(url: string): void; session?: SignInStorage | null; storage?: SignInStorage | null };

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkceChallenge(verifier: string, cryptoProvider = globalThis.crypto): Promise<string> {
  return base64url(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

export async function openRouterSignInUrl(url: string, session: SignInStorage, options: { model?: string; voiceModel?: string; imageModel?:string; sttModel?: string; ttsModel?: string; ttsVoice?: string; crypto?: Crypto } = {}): Promise<string> {
  const cryptoProvider = options.crypto ?? globalThis.crypto;
  const callback = new URL(url);
  callback.searchParams.delete('code');
  callback.searchParams.delete('state');
  const verifier = base64url(cryptoProvider.getRandomValues(new Uint8Array(32)));
  const state = base64url(cryptoProvider.getRandomValues(new Uint8Array(32)));
  callback.searchParams.set('state', state);
  const challenge = await pkceChallenge(verifier, cryptoProvider);
  session.setItem(OPENROUTER_PKCE_KEY, JSON.stringify({ verifier, state, model: options.model, voiceModel: options.voiceModel, imageModel:options.imageModel, sttModel: options.sttModel, ttsModel: options.ttsModel, ttsVoice: options.ttsVoice }));
  const auth = new URL(AUTH_URL);
  auth.searchParams.set('callback_url', callback.href);
  auth.searchParams.set('code_challenge', challenge);
  auth.searchParams.set('code_challenge_method', 'S256');
  return auth.href;
}

export async function completeOpenRouterSignIn(nav: SignInNavigation, request: typeof fetch = globalThis.fetch): Promise<boolean> {
  const callback = new URL(nav.url);
  if (!callback.searchParams.has('code')) return false;
  const code = callback.searchParams.get('code');
  const state = callback.searchParams.get('state');
  registerAISecret(code ?? undefined);
  callback.searchParams.delete('code');
  callback.searchParams.delete('state');
  nav.replace(callback.href);

  let pending: z.infer<typeof pendingSchema>;
  try {
    const raw = nav.session?.getItem(OPENROUTER_PKCE_KEY);
    nav.session?.removeItem(OPENROUTER_PKCE_KEY);
    pending = pendingSchema.parse(JSON.parse(raw ?? 'null'));
  } catch {
    throw new Error('OpenRouter sign-in expired. Start sign-in again in this tab.');
  }
  if (!code || state !== pending.state) throw new Error('OpenRouter sign-in could not be verified. Start sign-in again.');
  registerAISecret(pending.verifier);
  let response: Response;
  try {
    response = await request(`${OPENROUTER_URL}/auth/keys`, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: pending.verifier, code_challenge_method: 'S256' }),
    });
  } catch {
    throw new Error('OpenRouter could not be reached. Check the network and sign in again.');
  }
  if (!response.ok) throw new Error('OpenRouter rejected the sign-in code. Start sign-in again.');
  const body = await response.json().catch(() => null);
  const result = keySchema.safeParse(body);
  if (!result.success) throw new Error('OpenRouter did not return an API key. Try signing in again.');
  const prior = loadAIConfig(nav.storage);
  saveAIConfig({ ...(prior.provider === 'openrouter' ? prior : defaultAIConfig('openrouter')), ...(pending.model ? { model: pending.model } : {}), ...(pending.voiceModel ? { voiceModel: pending.voiceModel } : {}),...(pending.imageModel?{imageModel:pending.imageModel}:{}), ...(pending.sttModel ? { sttModel: pending.sttModel } : {}), ...(pending.ttsModel ? { ttsModel: pending.ttsModel } : {}), ...(pending.ttsVoice ? { ttsVoice: pending.ttsVoice } : {}), apiKey: result.data.key }, nav.storage);
  return true;
}
