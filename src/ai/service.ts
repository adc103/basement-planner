import { z } from 'zod';
import { buildAIContext, type AISelection } from '../core/aiContext.js';
import type { SpatialMark } from '../core/marks.js';
import type { Plan } from '../core/plan.js';
import { applyProposal, ProposalSchema, type Proposal } from '../core/proposal.js';
import { createAIClient, jpegMessage, type AIMessage, type ClientOptions } from './client.js';
import { redactAISecrets, registerAISecret, type AIConfig } from './config.js';
import { AI_SYSTEM_PROMPT } from './prompt.js';

export const HISTORY_LIMIT = 6;
export type AITurn = { prompt: string; reply: string };
export type AIProgress = 'prepare' | 'waiting' | 'checking' | 'repairing';
export type AIResult = { reply: string; proposal?: Proposal; issue?: string };
export interface AIRequest {
  config: AIConfig;
  plan: Plan;
  marks: readonly SpatialMark[];
  selection: AISelection | null;
  prompt: string;
  history?: readonly AITurn[];
  activeProposal?: Proposal | null;
  photo?: Blob | null;
  signal?: AbortSignal;
  onProgress?: (stage: AIProgress) => void;
}

const replySchema = z.object({ reply: z.string().trim().min(1) });
const proposalField = z.object({ proposal: z.unknown().optional() });
type Parsed = { result: AIResult; error?: never } | { result?: never; error: string; reply?: string; reason?: string };

export function parseAIResponse(text: string, plan: Plan): Parsed {
  let json: unknown;
  try {
    const clean = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
    json = JSON.parse(clean, (_key, value: unknown) => typeof value === 'string' ? redactAISecrets(value) : value);
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Invalid JSON.' };
  }
  const response = replySchema.safeParse(json);
  if (!response.success) return { error: response.error.message };
  const { reply } = response.data;
  const { proposal } = proposalField.parse(json);
  if (proposal === undefined) return { result: { reply } };
  const parsed = ProposalSchema.safeParse(proposal);
  if (!parsed.success) return { reply, error: parsed.error.message, reason: 'The model returned invalid proposal fields.' };
  try {
    if (applyProposal(plan, parsed.data) === plan) throw new Error('This proposal would make no changes.');
    return { result: { reply, proposal: parsed.data } };
  } catch (error) {
    const message = error instanceof Error ? redactAISecrets(error.message) : 'The proposal cannot be applied to the plan.';
    return { reply, error: message, reason: message.split('\n')[0]?.slice(0, 180) };
  }
}

export const aiService = {
  async ask(input: AIRequest, options?: ClientOptions): Promise<AIResult> {
    const { plan, marks, selection, activeProposal, photo, signal, history = [], onProgress } = input;
    onProgress?.('prepare');
    registerAISecret(input.config.apiKey);
    const client = createAIClient(input.config, options);
    const context = {
      plan: buildAIContext(plan, marks, selection),
      activeProposal: activeProposal ?? undefined,
      photoAttached: !!photo,
    };
    const user = await jpegMessage(`Committed plan and current context (JSON):\n${JSON.stringify(context, (_key, value: unknown) => typeof value === 'string' ? redactAISecrets(value) : value)}\n\nUser request:\n${redactAISecrets(input.prompt)}`, photo, signal);
    const messages: AIMessage[] = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
    for (const turn of history.slice(-HISTORY_LIMIT)) {
      messages.push({ role: 'user', content: redactAISecrets(turn.prompt) }, { role: 'assistant', content: redactAISecrets(turn.reply) });
    }
    messages.push(user);
    onProgress?.('waiting');
    const first = await client.complete(messages, signal);
    onProgress?.('checking');
    const parsed = parseAIResponse(first, plan);
    if (parsed.result) return parsed.result;
    const repair: AIMessage = {
      role: 'user',
      content: `Your previous JSON or proposal failed validation. Correct the response and return only the JSON object. Exact error:\n${redactAISecrets(parsed.error)}`,
    };
    let retry: Parsed;
    onProgress?.('repairing');
    try {
      retry = parseAIResponse(await client.complete([
        ...messages, { role: 'assistant', content: redactAISecrets(first) || '[Empty response]' }, repair,
      ], signal), plan);
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError') || !parsed.reply) throw error;
      return { reply: parsed.reply, issue: 'The proposal could not be repaired because the provider did not complete the retry.' };
    }
    if (retry.result) return retry.result;
    return {
      reply: retry.reply ?? parsed.reply ?? 'The model did not return a usable reply. Try rephrasing your request.',
      issue: retry.reply || parsed.reply ?  `The proposal could not be applied. ${retry.reason ?? parsed.reason ?? 'The retry returned invalid JSON.'}` : undefined,
    };
  },
};
