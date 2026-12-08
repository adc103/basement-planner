import { z } from 'zod';
import { needsAPIKey, normalizeAIConfig, registerAISecret, type AIConfig } from './config.js';

type Content = string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
export type AIMessage = { role: 'system' | 'user' | 'assistant'; content: Content };
export type ClientOptions = { fetch?: typeof fetch; origin?: string };

const completionSchema = z.object({ choices: z.array(z.object({
  finish_reason: z.string().nullable().optional(),
  message: z.object({ content: z.string().nullable(), refusal: z.string().nullable().optional() }),
})).min(1) });

async function jsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return text; }
}

function responseFormatRejected(status: number, body: unknown): boolean {
  if (status !== 400 && status !== 422) return false;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return /response[_ -]?format|json[_ -]?object|json mode/i.test(text)
    && /unsupported|not support|does not|invalid|unrecognized|unknown|unexpected|not allowed|not permitted|extra inputs/i.test(text);
}

function requestError(status: number, body: unknown): Error {
  if (status === 401 || status === 403) return new Error('The provider rejected the API key or its permissions. Check the key in AI Setup.');
  if (status === 402) return new Error('The provider needs available credits. Check API billing or choose another provider.');
  if (status === 429) return new Error('The provider is rate limited or out of quota. Wait a moment or check your API usage limits.');
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  if (/model_not_found|model.{0,90}(?:not found|does not exist|invalid|unavailable)|unknown model/i.test(text)) {
    return new Error('That model could not be found or your key cannot access it. Check the Model ID in AI Setup.');
  }
  if (status === 404) return new Error('The model or endpoint was not found. Check the Model ID and Base URL in AI Setup.');
  if ([400, 415, 422].includes(status) && /image|vision|multimodal/i.test(text)) {
    return new Error('The provider could not use the photo. Pick a vision-capable model or remove the camera frame.');
  }
  if (status >= 500) return new Error('The AI provider is temporarily unavailable. Try again shortly.');
  return new Error(`The provider rejected the request (HTTP ${status}). Check the endpoint and model settings in AI Setup.`);
}

/** An in-memory JPEG attachment. The provider request is the only destination. */
export async function jpegMessage(text: string, photo?: Blob | null, signal?: AbortSignal): Promise<AIMessage> {
  signal?.throwIfAborted();
  if (!photo) return { role: 'user', content: text };
  if (photo.type !== 'image/jpeg') throw new Error('Take a new camera frame to attach a JPEG.');
  const bytes = new Uint8Array(await photo.arrayBuffer());
  signal?.throwIfAborted();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { role: 'user', content: [
    { type: 'text', text },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${btoa(binary)}` } },
  ] };
}

export function createAIClient(input: AIConfig, options: ClientOptions = {}) {
  const config = normalizeAIConfig(input);
  if (config.provider === 'demo') throw new Error('Choose a live provider in AI Setup first.');
  if (needsAPIKey(config) && !config.apiKey) throw new Error('Save an API key for this provider in AI Setup first.');
  registerAISecret(config.apiKey);
  const request = options.fetch ?? globalThis.fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  if (config.provider === 'openrouter') {
    const origin = options.origin ?? globalThis.location?.origin;
    if (origin) {
      try { headers['HTTP-Referer'] = new URL(origin).origin; } catch { /* optional attribution */ }
    }
    headers['X-Title'] = 'Basement Planner';
  }
  let jsonMode = true;

  const send = async (messages: readonly AIMessage[], signal: AbortSignal | undefined, limit: number) => {
    signal?.throwIfAborted();
    try {
      const response = await request(`${config.baseUrl}/chat/completions`, {
        method: 'POST', headers, signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          model: config.model, messages,
          ...(config.provider === 'openai' ? { max_completion_tokens: limit } : { max_tokens: limit }),
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        }),
      });
      const body = await jsonBody(response);
      signal?.throwIfAborted();
      return { response, body };
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      if (config.provider === 'custom') {
        throw new Error('This browser could not reach the custom endpoint. Check its URL, allow this site’s origin in CORS, and use HTTPS if the browser blocks HTTP.');
      }
      throw new Error('The AI provider could not be reached. Check your internet connection and try again.');
    }
  };

  return {
    async complete(messages: readonly AIMessage[], signal?: AbortSignal, limit = 3200): Promise<string> {
      let out = await send(messages, signal, limit);
      if (jsonMode && !out.response.ok && responseFormatRejected(out.response.status, out.body)) {
        jsonMode = false;
        out = await send(messages, signal, limit);
      }
      if (!out.response.ok) throw requestError(out.response.status, out.body);
      const parsed = completionSchema.safeParse(out.body);
      if (!parsed.success) throw new Error('The endpoint did not return a Chat Completions response. Check OpenAI compatibility.');
      const response = parsed.data.choices[0]!;
      if (response.message.refusal || response.finish_reason === 'content_filter') throw new Error('The model declined the request. Try describing the layout question another way.');
      // An empty or truncated text response may still be eligible for the service's JSON repair.
      return response.message.content ?? '';
    },
  };
}

export async function testConnection(config: AIConfig, signal?: AbortSignal, options?: ClientOptions): Promise<void> {
  const reply = await createAIClient(config, options).complete([{ role: 'user', content: 'Reply with one JSON object: {"ok":true}' }], signal, 64);
  if (!reply.trim()) throw new Error('The provider returned no text. Check the Model ID or try a different model.');
}
