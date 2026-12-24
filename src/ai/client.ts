import OpenAI from 'openai';
import { z } from 'zod';
import { needsAPIKey, normalizeAIConfig, registerAISecret, redactAISecrets, type AIConfig } from './config.js';

type Content = string | Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } } | { type: 'image_url'; image_url: { url: string } } | { type: 'file'; file: { filename: string; file_data: string } }>;
const callSchema = z.object({
  id:z.string().min(1).max(512), type:z.literal('function'),
  function:z.object({name:z.string().min(1).max(64),arguments:z.string().max(16384)}),
});
export type FunctionCall = z.infer<typeof callSchema>;
export type CallBatch = {
  definitions: OpenAI.Chat.Completions.ChatCompletionTool[];
  calls: FunctionCall[];
  unavailable?: boolean;
  /** Let the model reason as long as it likes: it is writing code. */
  think?: boolean;
  /** The provider's record of the model's reasoning, to send back with its tool calls. */
  reasoning?: ReasoningDetail[];
  /** The readable part of this request's reasoning. */
  thought?: string;
  /** What to tell the model instead, when it turns out it cannot call tools. */
  withoutTools?: () => string;
};
export type ReasoningDetail = Record<string, unknown>;
export type AIMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: Content;
  tool_calls?: FunctionCall[]; tool_call_id?: string; reasoning_details?: ReasoningDetail[] };

function collect(batch: CallBatch | undefined, calls: unknown) {
  if (calls == null) return;
  const items=z.array(callSchema).max(8).parse(calls);
  if (!items.length) return;
  if (!batch || batch.unavailable || new Set(items.map(c=>c.id)).size!==items.length)
    throw Error('Invalid or unexpected AI tool calls.');
  batch.calls.push(...items);
}
/** Streamed reasoning arrives in pieces; join the pieces of each entry and
 * keep the entries in order, as providers require them back unchanged. */
function collectReasoning(into: ReasoningDetail[], pieces: unknown) {
  if (!Array.isArray(pieces)) return;
  for (const piece of pieces) {
    if (!piece || typeof piece !== 'object') continue;
    const next = piece as ReasoningDetail, last = into.at(-1);
    if (!last || last.type !== next.type || last.index !== next.index || (last.id && next.id && last.id !== next.id)) {
      into.push({ ...next });
      continue;
    }
    for (const [key, value] of Object.entries(next)) {
      if (value == null) continue;
      if ((key === 'text' || key === 'summary' || key === 'data') && typeof last[key] === 'string') last[key] += String(value);
      else last[key] = value;
    }
  }
}
export type ClientOptions = { fetch?: typeof fetch; origin?: string };

const completionSchema = z.object({ model: z.string().optional(), choices: z.array(z.object({
  finish_reason: z.string().nullable().optional(),
  message: z.object({ content: z.string().nullable().optional(), tool_calls:z.unknown().optional(), reasoning_details:z.unknown().optional(), refusal: z.string().nullable().optional() }),
})).min(1) });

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
export async function jpegMessage(text: string, photos?: Blob | readonly Blob[] | null, signal?: AbortSignal, files: readonly import('./attachments.js').AIFileAttachment[] = [], guides:readonly (Blob|undefined)[]=[]): Promise<AIMessage> {
  signal?.throwIfAborted();
  const frames = photos instanceof Blob ? [photos] : photos ?? [];
  if (!frames.length && !files.some(f => f.kind === 'pdf')) return { role: 'user', content: text };
  if (frames.length > 4) throw new Error('Attach up to four camera photos.');
  const content: Exclude<Content, string> = [{ type: 'text', text }];
  const append=async(photo:Blob)=>{
    if (photo.type !== 'image/jpeg') throw new Error('Take a new camera frame to attach a JPEG.');
    const bytes = new Uint8Array(await photo.arrayBuffer());
    signal?.throwIfAborted();
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${btoa(binary)}` } });
  };
  const paired=guides.some(Boolean);
  for(const [index,photo] of frames.entries()){
    if(paired)content.push({type:'text',text:'Photo '+index+' color view'});
    await append(photo);
    const guide=guides[index];
    if(guide){
      content.push({type:'text',text:'Photo '+index+' depth-guide view. Same capture, different projection. Black is missing. White highlights depth jumps. Use this image alone for depth-guide coordinates.'});
      await append(guide);
    }
  }
  for (const file of files) if (file.kind === 'pdf') {
    const bytes = new Uint8Array(await file.blob.arrayBuffer());
    signal?.throwIfAborted();
    let binary = '';
    for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
    content.push({type:'file',file:{filename:file.name,file_data:'data:application/pdf;base64,'+btoa(binary)}});
  }
  return { role: 'user', content };
}

/** Providers share the official SDK, with keys confined to the configured
 * endpoint. Local endpoints may omit authentication. */
export function createProviderSDK(input: AIConfig, options: ClientOptions = {}): OpenAI {
  const config = normalizeAIConfig(input);
  if (config.provider === 'demo') throw new Error('Choose a live provider in AI Setup first.');
  if (needsAPIKey(config) && !config.apiKey) throw new Error('Save an API key for this provider in AI Setup first.');
  registerAISecret(config.apiKey);
  const defaultHeaders: Record<string, string | null> = {};
  if (!config.apiKey) defaultHeaders.Authorization = null;
  if (config.provider === 'openrouter') {
    const origin = options.origin ?? globalThis.location?.origin;
    if (origin) {
      try { defaultHeaders['HTTP-Referer'] = new URL(origin).origin; } catch { /* optional attribution */ }
    }
    defaultHeaders['X-Title'] = 'Basement Planner';
  }
  return new OpenAI({
    apiKey: config.apiKey ?? 'local-no-key',
    baseURL: config.baseUrl,
    dangerouslyAllowBrowser: true,
    defaultHeaders,
    fetch: options.fetch ?? globalThis.fetch,
    fetchOptions: { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' },
    maxRetries: 0,
  });
}

type ThoughtDelta = { reasoning?: unknown; reasoning_content?: unknown; reasoning_details?: unknown };
function thoughtText(delta: ThoughtDelta): string {
  if (typeof delta.reasoning === 'string') return delta.reasoning;
  if (typeof delta.reasoning_content === 'string') return delta.reasoning_content;
  if (Array.isArray(delta.reasoning_details)) return delta.reasoning_details
    .map((detail) => typeof detail?.text === 'string' ? detail.text : typeof detail?.summary === 'string' ? detail.summary : '').join('');
  return '';
}

export const AI_TOKEN_BUDGET = 16384;
/** A turn that writes code thinks longer: its tokens and time per request. */
const CODE_TOKEN_BUDGET = 32768, CODE_TIMEOUT = 240_000, TIMEOUT = 120_000;

/**
 * Mark the system prompt (the same every request, about 4,600 tokens) as a
 * prompt-cache breakpoint. OpenRouter passes it to Claude, which caches only
 * marked prompts, and translates it for other providers; OpenAI, Gemini and
 * others also cache on their own. Later messages change every turn.
 */
export function cacheSystemPrompt(messages: readonly AIMessage[]): AIMessage[] {
  return messages.map((m) =>
    m.role === 'system' && typeof m.content === 'string'
      ? { role: 'system', content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }] }
      : m,
  );
}

export type ThoughtUpdate = (full: string, preview: string) => void;
/** Keep the full provider reasoning, but publish only readable whole-word
 * snapshots. During a sentence, leave the previous complete sentence alone
 * until a periodic update is due. */
export class ThoughtBuffer {
  private full = '';
  private boundary = 0;
  private last = -Infinity;
  private preview = '';
  constructor(private readonly publish: ThoughtUpdate) {}

  push(fragment: string, now: number): void {
    this.full += fragment;
    const remaining = this.full.slice(this.boundary);
    const ends = [...remaining.matchAll(/[.!?](?=\s|$)|\n/g)];
    if (ends.length) {
      const end = ends.at(-1)!.index! + 1;
      this.boundary += end;
      for (let i = ends.length - 1; i >= 0; i--) {
        const previous = i ? ends[i - 1].index! + 1 : 0;
        const sentence = remaining.slice(previous, ends[i].index! + 1).trim();
        if (sentence) { this.emit(sentence, now); break; }
      }
    } else if (now - this.last >= 600) {
      // A partial word can straddle stream chunks. Never reveal it until its
      // trailing whitespace or punctuation has arrived.
      const words = remaining.match(/^.*\s/s)?.[0].trim();
      if (words) this.emit(words, now);
    }
  }

  private emit(value: string, now: number): void {
    this.last = now;
    const cleaned = value.replace(/^#{1,6}\s+/, '').replace(/\s+/g, ' ');
    // Keep the beginning of a long sentence stable, rather than a sliding tail.
    const end = cleaned.lastIndexOf(' ', 220);
    this.preview = cleaned.length <= 220 ? cleaned : end > 0 ? cleaned.slice(0, end) + '...' : 'Reviewing details...';
    this.publish(redactAISecrets(this.full), redactAISecrets(this.preview));
  }

  finish(): void {
    if (!this.full) return;
    // The final fragment may be a complete thought without punctuation.
    const tail = this.full.slice(this.boundary).trim();
    if (tail) this.emit(tail, this.last);
    else this.publish(redactAISecrets(this.full), redactAISecrets(this.preview));
  }
}

function completionText(body: unknown, batch?: CallBatch, answered?: (model?: string) => void): string {
  const parsed = completionSchema.safeParse(body);
  if (!parsed.success) throw new Error('The endpoint did not return a Chat Completions response. Check OpenAI compatibility.');
  answered?.(parsed.data.model);
  const response = parsed.data.choices[0]!;
  if (response.finish_reason === 'length') throw new Error('The AI response was truncated at its token limit. Retry or request a smaller edit.');
  if (response.message.refusal || response.finish_reason === 'content_filter') throw new Error('The model declined the request. Try describing the layout question another way.');
  collect(batch,response.message.tool_calls);
  if (batch) collectReasoning(batch.reasoning ??= [], (response.message as { reasoning_details?: unknown }).reasoning_details);
  if (batch) batch.thought = thoughtText(response.message as ThoughtDelta);
  return response.message.content ?? '';
}

function retryDelay(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 800);
    signal.addEventListener('abort', abort, {once:true});
  });
}

export function createAIClient(input: AIConfig, options: ClientOptions = {}) {
  const config = normalizeAIConfig(input);
  const sdk = createProviderSDK(config, options);
  let jsonMode = true;
  let streaming = true;
  // What the provider says answered, which can differ from a "latest" alias.
  let answeredBy: string | undefined;
  const answered = (model?: string) => { if (model) answeredBy = model; };

  return {
    get answeredBy() { return answeredBy; },
    sdk,
    async complete(messages: readonly AIMessage[], signal?: AbortSignal, limit = AI_TOKEN_BUDGET, onThought?: ThoughtUpdate, batch?: CallBatch): Promise<string> {
      let partial = false;
      let retried = false;
      const timeout = AbortSignal.timeout(batch?.think ? CODE_TIMEOUT : TIMEOUT);
      if (batch?.think) limit = Math.max(limit, CODE_TOKEN_BUDGET);
      const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let sent = messages;
      while (true) {
        if (batch) { batch.reasoning = []; batch.thought = ''; }
        signal?.throwIfAborted();
        if (timeout.aborted) throw new Error('The AI provider timed out. Retry your request.');
        const params = {
          model: config.model,
          messages: (config.provider === 'openrouter' ? cacheSystemPrompt(sent) : sent) as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
          ...(config.provider === 'openai' ? { max_completion_tokens: limit } : { max_tokens: limit }),
          ...(batch && !batch.unavailable ? {tools:batch.definitions} : {}),
          ...(jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
          // Low effort about halves the wait on reasoning models (Sonnet 5.5: 5 s
          // median instead of 11 on the evals); models that do not reason ignore it.
          ...(config.provider === 'openrouter' && config.thinking !== 'thorough' && !batch?.think ? { reasoning: { effort: 'low' } } : {}),
        };
        try {
          if (!streaming) return completionText(await sdk.chat.completions.create({ ...params, stream: false }, { signal: lifetime }),batch,answered);
          const { data, response } = await sdk.chat.completions.create({ ...params, stream: true }, { signal: lifetime }).withResponse();
          // Some compatible endpoints return JSON even when stream:true.
          if (response.headers.get('content-type')?.includes('application/json')) return completionText(await response.json(),batch,answered);
          const calls: FunctionCall[] = [];
          let reply = '';
          const thoughts = onThought ? new ThoughtBuffer(onThought) : null;
          for await (const chunk of data) {
            lifetime.throwIfAborted();
            if ((chunk as unknown as {error?: unknown}).error) throw new Error('The provider interrupted the response. Try again.');
            answered(chunk.model);
            const choice = chunk.choices?.[0];
            if (choice?.finish_reason === 'length') throw new Error('The AI response was truncated at its token limit. Retry or request a smaller edit.');
            if (!choice?.delta) continue;
            partial = true;
            if (choice.delta.refusal || choice.finish_reason === 'content_filter') throw new Error('The model declined the request. Try describing the layout question another way.');
            for (const fragment of choice.delta.tool_calls ?? []) {
              const i=fragment.index;
              if (!Number.isInteger(i) || i<0 || i>=8) throw Error('Invalid AI tool call index.');
              const call=calls[i] ??= {id:'',type:'function',function:{name:'',arguments:''}};
              call.id+=fragment.id ?? '';
              call.function.name+=fragment.function?.name ?? '';
              call.function.arguments+=fragment.function?.arguments ?? '';
              if (call.function.arguments.length>16384) throw Error('AI tool arguments too large.');
            }
            reply += choice.delta.content ?? '';
            if (batch) collectReasoning(batch.reasoning!, (choice.delta as ThoughtDelta).reasoning_details);
            const fragment = thoughtText(choice.delta as ThoughtDelta);
            if (fragment) thoughts?.push(fragment, performance.now());
            if (fragment && batch) batch.thought += fragment;
          }
          lifetime.throwIfAborted();
          collect(batch,calls);
          thoughts?.finish();
          return reply;
        } catch (error) {
          if (signal?.aborted) signal.throwIfAborted();
          if (timeout.aborted) throw new Error('The AI provider timed out. Retry your request.');
          if (error instanceof Error && ['AbortError', 'APIUserAbortError'].includes(error.name)) throw new DOMException('Aborted','AbortError');
          const status = (error as { status?: number })?.status;
          const body = (error as { error?: unknown })?.error ?? (error instanceof Error ? error.message : String(error));
          if (!partial && status && jsonMode && responseFormatRejected(status, body)) { jsonMode = false; continue; }
          if (!partial && batch && !batch.unavailable && !messages.some(m=>m.role==='tool') &&
              status && [400,404,422,501].includes(status) && /\btools?\b|function.calling/i.test(JSON.stringify(body))) {
            batch.unavailable=true;
            const note = batch.withoutTools?.();
            if (note) sent = [...sent, { role: 'user', content: note }];
            continue;
          }
          // Should an endpoint refuse the reasoning it sent, carry on without it.
          if (!partial && status === 400 && sent.some(m => m.reasoning_details) && /reasoning|thinking|thought/i.test(JSON.stringify(body))) {
            sent = sent.map(({ reasoning_details: _dropped, ...message }) => message);
            continue;
          }
          if (!partial && streaming && config.provider === 'custom' && status && [400, 405, 415, 422, 501].includes(status)
              && /stream/i.test(JSON.stringify(body))) { streaming = false; continue; }
          if (!partial && !retried && status && (status === 429 || status >= 500)) {
            retried = true;
            await retryDelay(lifetime);
            continue;
          }
          if (status) throw requestError(status, body);
          if (error instanceof OpenAI.APIConnectionError) {
            if (config.provider === 'custom') throw new Error('This browser could not reach the custom endpoint. Check its URL, allow this site’s origin in CORS, and use HTTPS if the browser blocks HTTP.');
            throw new Error('The AI provider could not be reached. Check your internet connection and try again.');
          }
          throw error;
        }
      }
    },
  };
}

export async function testConnection(config: AIConfig, signal?: AbortSignal, options?: ClientOptions): Promise<void> {
  const reply = await createAIClient(config, options).complete([{ role: 'user', content: 'Reply with one JSON object: {"ok":true}' }], signal, 384);
  if (!reply.trim()) throw new Error('The provider returned no text. Check the Model ID or try a different model.');
}
