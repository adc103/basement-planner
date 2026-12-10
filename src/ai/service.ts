import { z } from 'zod';
import { buildAIContext, type AISelection, type AIDetectedObject, type AIViewer, type AIPhotoContext } from '../core/aiContext.js';
import type { SpatialMark } from '../core/marks.js';
import type { Plan } from '../core/plan.js';
import { applyProposal, ProposalSchema, type Proposal } from '../core/proposal.js';
import { createAIClient, jpegMessage, type AIMessage, type ClientOptions } from './client.js';
import { redactAISecrets, registerAISecret, type AIConfig } from './config.js';
import { isScriptModel } from '../core/proceduralModel.js';
import { prepareModelScript } from '../plan/model-sandbox.js';
import { AI_SYSTEM_PROMPT } from './prompt.js';

export const HISTORY_LIMIT = 6;
export type AITurn = { prompt: string; reply: string };
export type AIProgress = 'prepare' | 'waiting' | 'checking' | 'compiling' | 'repairing';
export type AIResult = { reply: string; proposal?: Proposal; issue?: string };
export interface AIRequest {
  config: AIConfig;
  plan: Plan;
  marks: readonly SpatialMark[];
  selection: AISelection | null;
  prompt: string;
  history?: readonly AITurn[];
  activeProposal?: Proposal | null;
  adjustedPreviewPlan?: Plan | null;
  photo?: Blob | null;
  photos?: readonly { blob: Blob; context?: AIPhotoContext }[];
  signal?: AbortSignal;
  viewer?: AIViewer | null;
  detectedObjects?: readonly AIDetectedObject[];
  onThought?: (excerpt: string) => void;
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
    const photos = input.photos ?? (photo ? [{ blob: photo }] : []);
    if (photos.length > 4) throw new Error('Attach up to four camera photos.');
    const context = {
      plan: buildAIContext(plan, marks, selection, input.viewer, input.detectedObjects),
      activeProposal: activeProposal ?? undefined,
      adjustedPreviewPlan: input.adjustedPreviewPlan ? buildAIContext(input.adjustedPreviewPlan, marks, selection, input.viewer, input.detectedObjects) : undefined,
      photoAttached: photos.length > 0,
      photos: photos.map((entry, index) => ({ index, ...('context' in entry ? entry.context : undefined) })),
    };
    const user = await jpegMessage(`Committed plan and current context (JSON):\n${JSON.stringify(context, (_key, value: unknown) => typeof value === 'string' ? redactAISecrets(value) : value)}\n\nUser request:\n${redactAISecrets(input.prompt)}`, photos.map(entry => entry.blob), signal);
    const messages: AIMessage[] = [{ role: 'system', content: AI_SYSTEM_PROMPT }];
    for (const turn of history.slice(-HISTORY_LIMIT)) {
      messages.push({ role: 'user', content: redactAISecrets(turn.prompt) }, { role: 'assistant', content: redactAISecrets(turn.reply) });
    }
    messages.push(user);
    let lastReply: string | undefined, reason = 'The model did not return valid JSON.';
    for (let attempt = 0; attempt <= 2; attempt++) {
      onProgress?.(attempt ? 'repairing' : 'waiting');
      let raw: string;
      try {
        raw = await client.complete(messages, signal, 8192, input.onThought);
      } catch (error) {
        if (signal?.aborted || !lastReply) throw error;
        return { reply: lastReply, issue: 'The proposal could not be repaired because the provider did not complete the retry.' };
      }
      onProgress?.('checking');
      let parsed = parseAIResponse(raw, plan);
      if (parsed.result) {
        const { result } = parsed;
        try {
          for (const change of result.proposal?.changes ?? []) {
            if (change.kind === 'defineModel' && isScriptModel(change.model)) {
              onProgress?.('compiling');
              try { await prepareModelScript(change.model, signal); }
              catch (error) { throw new Error(`Model ${change.id}: ${error instanceof Error ? error.message : 'Invalid script.'}`); }
            }
          }
          signal?.throwIfAborted();
          return result;
        } catch (error) {
          signal?.throwIfAborted();
          const message = redactAISecrets(error instanceof Error ? error.message : 'Invalid model.');
          parsed = { reply: result.reply, error: message.slice(0, 1500), reason: message.split('\n')[0].slice(0,180) };
        }
      }
      lastReply = parsed.reply ?? lastReply;
      reason = parsed.reason ?? reason;
      if (attempt < 2) messages.push(
        { role: 'assistant', content: redactAISecrets(raw) || '[Empty response]' },
        { role: 'user', content: `Your previous JSON or proposal failed validation. Correct the response and return only the JSON object. Exact error:\n${redactAISecrets(parsed.error)}` },
      );
    }
    return { reply: lastReply ?? 'The model did not return a usable reply. Try rephrasing your request.',
      issue: `The proposal could not be applied after two repair attempts. ${reason}` };
  },
};
