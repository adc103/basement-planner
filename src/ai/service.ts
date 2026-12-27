import {FIT_FALLBACK,measurementNote} from '../core/photo-quality.js';
import type { PlannerTurn, ToolName } from './planner-tools.js';
import type { CallBatch } from './client.js';
import { proposalProblems, type PlanProblem } from '../core/proposal-check.js';
import { MAX_FILES, MAX_PDF_BYTES, MAX_TEXT_BYTES, type AIFileAttachment } from './attachments.js';
import { z } from 'zod';
import { SpatialSurfaceSchema, resolveSpatialSurface, type SpatialSurface } from '../core/spatialUI.js';
import {
  buildAIContext,
  type AISelection,
  type AIDetectedObject,
  type AIViewer,
  type AIPhotoContext,
} from '../core/aiContext.js';
import type { SpatialMark } from '../core/marks.js';
import type { Plan } from '../core/plan.js';
import {
  applyProposal,
  ProposalSchema,
  resolveProposalReference,
  type Proposal,
  type ProposalReferences,
  type ProposalOutcome,
} from '../core/proposal.js';
import {
  AI_TOKEN_BUDGET,
  createAIClient,
  jpegMessage,
  type AIMessage,
  type ClientOptions,
  type ThoughtUpdate,
} from './client.js';
import { redactAISecrets, registerAISecret, type AIConfig } from './config.js';
import { isScriptModel } from '../core/proceduralModel.js';
import { prepareModelScript } from '../plan/model-sandbox.js';
import { AI_SYSTEM_PROMPT, SPOKEN_REPLY_GUIDANCE } from './prompt.js';

export const HISTORY_LIMIT = 6;
export type AITurn = { prompt: string; reply: string };
export type AIProgress = ToolName | 'prepare' | 'waiting' | 'checking' | 'compiling' | 'repairing';
const focusSchema = z.object({
  guide: z.enum(['width','length','height','depth','thickness','swing','clearance']).optional().catch(undefined),
  kind: z.enum(['wall', 'door', 'cutout', 'fixture', 'room']),
  id: z.string(),
  label: z.string().trim().max(48).optional(),
});
export type AIFocus = z.infer<typeof focusSchema>;
export type AIResult = {
  /** Local outcomes only. Never parsed from provider text. */
  retake?:boolean;
  measurementNote?:string;
  reply: string;
  action?: z.infer<typeof cameraAction>;
  focus?: AIFocus[];
  proposal?: Proposal;
  surface?: SpatialSurface;
  issue?: string;
  /** What the deterministic check still finds wrong with the proposal (see proposalProblems). */
  warnings?: string[];
  /** The fixtures those warnings are about, to point out in the room. */
  warningFixtures?: string[];
};
export interface AIRequest {
  tools?: PlannerTurn;
  visibleMeasurement?:ReturnType<import('../core/measurement.js').MeasurementEdit['context']>;
  lastSubject?: AISelection | null;
  passiveSelection?: boolean;
  hasCapture?: boolean;
  voiceMode?: boolean;
  /** A temporary point created for this single Ask Here utterance. */
  askHere?: boolean;
  destinationMarkId?: string;
  config: AIConfig;
  plan: Plan;
  marks: readonly SpatialMark[];
  selection: AISelection | null;
  prompt: string;
  history?: readonly AITurn[];
  olderHistory?: string;
  activeProposal?: Proposal | null;
  previousProposalOutcome?: ProposalOutcome;
  adjustedPreviewPlan?: Plan | null;
  photo?: Blob | null;
  photos?: readonly { blob: Blob; guide?: Blob; context?: AIPhotoContext }[];
  files?: readonly AIFileAttachment[];
  signal?: AbortSignal;
  viewer?: AIViewer | null;
  detectedObjects?: readonly AIDetectedObject[];
  onThought?: ThoughtUpdate;
  onProgress?: (stage: AIProgress) => void;
}

const cameraAction = z.enum(['openCamera']);
const replySchema = z.object({ reply: z.string().trim().min(1), action: cameraAction.optional() });

const EDIT_VERB =
  /^(?:add|build|change|create|delete|design|duplicate|edit|extend|furnish|generate|hide|install|lengthen|make|model|move|paint|place|rearrange|recolor|remove|replace|resize|restore|rotate|shift|shorten|slide|swap|turn|update|widen)\b/i;

function voiceModelFor(input: AIRequest, photoCount: number, fileCount: number): string | undefined {
  if (
    (!input.voiceMode && !input.askHere) ||
    !input.config.voiceModel ||
    photoCount ||
    fileCount ||
    input.activeProposal ||
    (input.marks.length && (!input.askHere || input.marks.length !== 1 || input.marks[0].kind !== 'point'))
  )
    return;
  const request = input.prompt
    .trim()
    .replace(
      /^(?:please\s+)?(?:(?:can|could|would|will) you\s+|i (?:want|need|would like) you to\s+|let['’]s\s+)?(?:please\s+)?/i,
      '',
    );
  if (
    (input.askHere && (!/^(?:what|how|which|where|why|is|are|does|do|would|will)\b/i.test(request) ||
      /\b(?:add|build|change|create|delete|design|edit|furnish|generate|hide|install|make|move|paint|place|put|remove|replace|resize|rotate|set|show|swap|turn|update)\b/i.test(request))) ||
    EDIT_VERB.test(request) ||
    /\b(?:design|create|generate|propose|model|build|furnish) (?:me )?(?:a|an|the|this|my|our) (?:new |different )?(?:3d |floor )?(?:model|layout|plan|room|basement|furniture)\b/i.test(
      request,
    ) ||
    /\b(?:should|needs? to|must) (?:be )?(?:moved|removed|added|painted|resized|replaced)\b/i.test(request)
  )
    return;
  return input.config.voiceModel;
}
const proposalField = z.object({
  proposal: z.unknown().optional(),
  focus: z.unknown().optional(),
  surface: z.unknown().optional(),
});
type Parsed = { result: AIResult; error?: never } | { result?: never; error: string; reply?: string; reason?: string };

/** Prefer the entire JSON, otherwise scan balanced top-level objects while
 * respecting quoted strings and escaping (including embedded model scripts).
 * Never promote nested objects from an unfinished outer response. */
function extractResponse(text: string): unknown {
  const parse = (source: string): unknown =>
    JSON.parse(source, (_key, value: unknown) => (typeof value === 'string' ? redactAISecrets(value) : value));
  try {
    return parse(text.trim());
  } catch {
    /* optional prose / code fences */
  }
  let start = -1,
    depth = 0,
    quoted = false,
    escaped = false;
  let first: unknown;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (depth === 0) {
      if (char === '{') {
        // Ignore prose braces unless the next token could begin a JSON object.
        let next = i + 1;
        while (next < text.length && /\s/.test(text[next])) next++;
        if (text[next] === '"' || text[next] === '}') {
          start = i;
          depth = 1;
          quoted = escaped = false;
        }
      }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try {
        const candidate = parse(text.slice(start, i + 1));
        first ??= candidate;
        if (candidate && typeof candidate === 'object' && 'reply' in candidate) return candidate;
      } catch {
        /* not a JSON object; continue past this balanced segment */
      }
    }
  }
  if (first !== undefined) return first;
  throw new Error('The model did not return a complete JSON object.');
}

export function parseAIResponse(
  text: string,
  plan: Plan,
  preview?: Plan | null,
  activeProposal?: Proposal | null,
): Parsed {
  let json: unknown;
  try {
    json = extractResponse(text);
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Invalid JSON.' };
  }
  const response = replySchema.safeParse(json);
  if (!response.success) return { error: response.error.message };
  const { reply, action } = response.data;
  const { proposal, focus: rawFocus, surface: rawSurface } = proposalField.parse(json);
  const result: AIResult = { reply, ...(action ? { action } : {}) };
  const references: ProposalReferences = new Map();
  let target = plan;
  try {
    if (proposal !== undefined) {
      const parsed = ProposalSchema.safeParse(proposal);
      if (!parsed.success)
        return { reply, error: parsed.error.message, reason: 'The model returned invalid proposal fields.' };
      target = applyProposal(plan, parsed.data, references);
      if (target === plan) throw new Error('This proposal would make no changes.');
      result.proposal = parsed.data;
    }
    const visible = result.proposal ? target : (preview ?? target);
    const focus: AIFocus[] = [];
    if (Array.isArray(rawFocus))
      for (const entry of rawFocus) {
        const parsed = focusSchema.safeParse(entry);
        if (!parsed.success) continue;
        const f = parsed.data;
        const id = resolveProposalReference(references, f.kind, f.id);
        const items =
          f.kind === 'wall'
            ? visible.walls
            : f.kind === 'door'
              ? visible.openings
              : f.kind === 'cutout'
                ? visible.cutouts
                : f.kind === 'fixture'
                  ? visible.fixtures
                  : visible.rooms;
        if (items.some((item) => item.id === id) && !focus.some((item) => item.kind === f.kind && item.id === f.id))
          focus.push(f);
        if (focus.length === 4) break;
      }
    if (focus.length) result.focus = focus;
    if (rawSurface !== undefined) {
      const parsed = SpatialSurfaceSchema.parse(rawSurface);
      resolveSpatialSurface(
        parsed,
        result.proposal ? target : (preview ?? target),
        (kind, id) => resolveProposalReference(references, kind, id),
        (result.proposal ?? activeProposal)?.changes.length ?? 0,
      );
      result.surface = parsed;
    }
    return { result };
  } catch (error) {
    const message =
      error instanceof Error ? redactAISecrets(error.message) : 'The proposal cannot be applied to the plan.';
    return { reply, error: message, reason: message.split('\n')[0]?.slice(0, 180) };
  }
}

function brief(text: string, limit: number): string {
  return redactAISecrets(
    text
      .replace(/```[\s\S]*?(?:```|$)/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  ).slice(0, limit);
}

export function rememberOlderTurn(summary: string, turn: AITurn): string {
  const note = `User asked ${brief(turn.prompt, 130)}. Assistant said ${brief(turn.reply, 180)}`;
  const notes = summary ? summary.split('\n') : [];
  notes.push(note);
  while (notes.join('\n').length > 1600) notes.shift();
  return notes.join('\n');
}

function omitModelSource(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && 'kind' in value && value.kind === 'script' && 'code' in value) {
    const { code: _source, ...metadata } = value;
    return metadata;
  }
  return value;
}

function repairContext(raw: string): string {
  try {
    return redactAISecrets(JSON.stringify(extractResponse(raw), omitModelSource)).slice(0, 6000);
  } catch {
    return 'The previous response did not contain a complete JSON object.';
  }
}

/** Problems as result fields: the sentences, and the fixtures they are about. */
function flagged(problems: readonly PlanProblem[]): Pick<AIResult, 'warnings' | 'warningFixtures'> {
  return { warnings: problems.map((p) => p.text), warningFixtures: [...new Set(problems.map((p) => p.fixtureId).filter(Boolean))] };
}

export const aiService = {
  async ask(input: AIRequest, options?: ClientOptions): Promise<AIResult> {
    const { plan, marks, selection, activeProposal, photo, signal, history = [], onProgress } = input;
    onProgress?.('prepare');
    registerAISecret(input.config.apiKey);
    const photos = input.photos ?? (photo ? [{ blob: photo }] : []);
    if (photos.length > 4) throw new Error('Attach up to four camera photos.');
    const files = input.files ?? [];
    if (
      files.length > MAX_FILES ||
      files.some((f) =>
        f.kind === 'pdf' ? f.blob.size > MAX_PDF_BYTES : new TextEncoder().encode(f.text).length > MAX_TEXT_BYTES,
      )
    )
      throw new Error('Attachment limit exceeded.');
    const voiceModel = voiceModelFor(input, photos.length, files.length);
    const client = createAIClient(voiceModel ? { ...input.config, model: voiceModel } : input.config, options);
    const sourceIds = new Set<string>();
    const prompt = input.prompt.toLowerCase();
    if (/\b(edit|refine|change|revise|adjust|update|match|redesign)\b/.test(prompt)) {
      for (const fixture of input.adjustedPreviewPlan?.fixtures ?? plan.fixtures)
        if (
          fixture.assetId &&
          (prompt.includes(fixture.assetId.toLowerCase()) ||
            (fixture.label.length >= 3 && prompt.includes(fixture.label.toLowerCase())) ||
            input.viewer?.lookingAt?.id === fixture.id)
        )
          sourceIds.add(fixture.assetId);
      const model = input.activeProposal?.changes.find((change) => change.kind === 'defineModel');
      if (!sourceIds.size && model) sourceIds.add(model.id);
    }
    const currentContext = buildAIContext(
      plan,
      marks,
      selection,
      input.viewer,
      input.detectedObjects,
      input.hasCapture,
      sourceIds,
    );
    const previewContext = input.adjustedPreviewPlan
      ? buildAIContext(
          input.adjustedPreviewPlan,
          marks,
          selection,
          input.viewer,
          input.detectedObjects,
          input.hasCapture,
          sourceIds,
        )
      : undefined;
    if (previewContext) {
      const existing = new Map(
        currentContext.models.map((model) => [model.id, 'code' in model ? model.code : undefined]),
      );
      previewContext.models = previewContext.models.map((model) => {
        if (!('code' in model) || existing.get(model.id) !== model.code) return model;
        const { code: _source, ...summary } = model;
        return summary;
      });
    }
    let olderHistory = input.olderHistory ?? '';
    for (const turn of history.slice(0, Math.max(0, history.length - HISTORY_LIMIT)))
      olderHistory = rememberOlderTurn(olderHistory, turn);
    const context = {
      files: files.map((f) => (f.kind === 'text' ? f : { kind: f.kind, name: f.name, size: f.size })),
      plan: currentContext,
      destinationMarkId: input.destinationMarkId,
      visibleMeasurement:input.visibleMeasurement,
      previousSubject: input.lastSubject ?? undefined,
      selectionCarriedOver: input.passiveSelection,
      review: input.tools?.context,
      activeProposal: activeProposal ? JSON.parse(JSON.stringify(activeProposal, omitModelSource)) : undefined,
      olderConversation: olderHistory || undefined,
      previousProposalOutcome: input.previousProposalOutcome,
      adjustedPreviewPlan: previewContext,
      photoAttached: photos.length > 0,
      photos: photos.map((entry, index) => ({ index, ...('context' in entry ? entry.context : undefined) })),
    };
    const user = await jpegMessage(
      `Committed plan and current context (JSON):\n${JSON.stringify(context, (_key, value: unknown) => (typeof value === 'string' ? redactAISecrets(value) : value))}\n\nUser request:\n${redactAISecrets(input.prompt)}`,
      photos.map((entry) => entry.blob),
      signal,
      files,
      photos.map(entry=>'guide' in entry?entry.guide:undefined),
    );
    const messages: AIMessage[] = [
      { role: 'system', content: input.voiceMode ? AI_SYSTEM_PROMPT + SPOKEN_REPLY_GUIDANCE : AI_SYSTEM_PROMPT },
    ];
    for (const turn of history.slice(-HISTORY_LIMIT)) {
      messages.push(
        { role: 'user', content: redactAISecrets(turn.prompt).slice(0, 8000) },
        {
          role: 'assistant',
          content: redactAISecrets(
            turn.reply.replace(/```(?:js|javascript)[^\n]*\n[\s\S]{512,}?```/gi, '[Model source omitted]'),
          ).slice(0, 4000),
        },
      );
    }
    messages.push(user);
    const tools=input.tools;
    const definitions=tools?.definitions??[];
    const local=definitions.some(d=>d.type==='function'&&d.function.name==='measureLandmarks');
    const batch:CallBatch|undefined=tools ? {definitions,calls:[],think:!local&&definitions.some(d=>d.type==='function'&&d.function.name==='runCode'),
      withoutTools:()=>tools.depthNotes()} : undefined;
    let lastReply: string | undefined,
      reason = 'The model did not return valid JSON.';
    // A valid proposal sent back once for its problems; returned as is if the fix fails.
    let checked: AIResult | undefined;
    let nudged = false;
    for (let attempt = 0; attempt <= 2; attempt++) {
      onProgress?.(attempt ? 'repairing' : 'waiting');
      let raw: string;
      try {
        for (;;) {
          if (batch) batch.calls=[];
          try {
            raw = await client.complete(messages, signal, AI_TOKEN_BUDGET, input.onThought, batch);
          } finally {
            // Kept even when the request fails: that is when it is most useful.
            if (tools && batch?.thought) { tools.thinking.push(batch.thought.slice(0, 20000)); batch.thought = ''; }
          }
          signal?.throwIfAborted();
          if (tools) tools.answeredBy = client.answeredBy;
          if (!tools || !batch?.calls.length) break;
          tools.batch(batch.calls);
          messages.push({role:'assistant',content:redactAISecrets(raw),tool_calls:batch.calls,
            // Signed by the provider and returned to it, so passed on untouched.
            ...(input.config.provider==='openrouter'&&batch.reasoning?.length?{reasoning_details:batch.reasoning}:{})});
          for (const call of batch.calls) {
            signal?.throwIfAborted();
            const report=(name:ToolName)=>onProgress?.(name);
            let output:unknown;
            if(call.function.name==='measureLandmarks'){
              const fit=await tools.measureLandmarks(call,report,signal);
              output=fit;
              if('error' in fit&&'retake' in fit&&fit.retake&&batch.calls.length===1&&photos.length===1&&!files.length&&
                !tools.edited&&!activeProposal&&!tools.preview){
                return tools.finish({reply:fit.error,retake:true});
              }
              if('dimensionsOnly' in fit&&fit.dimensionsOnly&&tools.calls.length===1&&batch.calls.length===1&&
                photos.length===1&&!files.length&&!activeProposal&&!input.visibleMeasurement&&!tools.edited&&
                !fit.flags.includes('no measured floor for height')){
                const names:Record<string,string>={longSide:'long side',shortSide:'short side',heightAboveFloor:'height above floor',
                  outsideWidth:'outside width',footLength:'foot length',tubeDiameter:'tube diameter'};
                const sizes=Object.entries(fit.dimensionsIn).map(([key,n])=>(names[key]??key)+' '+Number(n.toFixed(1))+'″');
                const note=measurementNote(fit.flags);
                return tools.finish({reply:'Estimated '+sizes.join(', ')+'.'+(note?' '+note:''),measurementNote:note});
              }
              if('error' in fit)batch.think=true;
            }else if(call.function.name==='runCode'){
              batch.think=true;
              output=await tools.runCode(call,report,signal);
            }else output=tools.execute(call,report);
            const content=JSON.stringify(output,(_key,v)=>typeof v==='string'?redactAISecrets(v):v);
            messages.push({role:'tool',tool_call_id:call.id,content:content.length<=24000?content:
              call.function.name==='runCode'?'{"error":"Result too large. Log and return less."}':'{"error":"Result too large. Inspect one element by ID."}'});
          }
          signal?.throwIfAborted();
          if (tools.wrappingUp) messages.push({role:'user',content:'From the app: you are nearly out of tool calls. Reply now with your best answer.'});
          const views=await tools.renderViews();
          if (views.length) messages.push(await jpegMessage(
            'Images from the app, not from the user, in this order:\n'+views.map((v,i)=>`${i+1}. ${v.label}`).join('\n'),
            views.map(v=>v.image),signal));
        }
      } catch (error) {
        if (tools?.used) throw error;
        if (checked && !signal?.aborted) return checked;
        if (signal?.aborted || !lastReply) throw error;
        return {
          reply: lastReply,
          issue: 'The proposal could not be repaired because the provider did not complete the retry.',
        };
      }
      onProgress?.('checking');
      let parsed = parseAIResponse(raw, plan, tools?.plan ?? input.adjustedPreviewPlan, tools?.proposal ?? input.activeProposal);
      if (parsed.result) {
        const { result } = parsed;
        // Asking for a better photo is the last resort: have code try this one first.
        if (batch && !batch.unavailable && !nudged && attempt < 2 && result.action === 'openCamera' && !result.proposal && tools?.codeUntried) {
          nudged = true;
          batch.think = true;
          messages.push(
            { role: 'assistant', content: repairContext(raw) },
            { role: 'user', content: `From the app: if this is about a size and any of the object is visible, do not ask for another photo yet. ${FIT_FALLBACK} Otherwise return the same reply.` },
          );
          continue;
        }
        try {
          if (tools?.used) {
            const completed=tools.finish(result);
            if (completed!==result) return completed;
            if (tools.edited) return result;
          }
          for (const change of result.proposal?.changes ?? []) {
            if (change.kind === 'defineModel' && isScriptModel(change.model)) {
              onProgress?.('compiling');
              try {
                await prepareModelScript(change.model, signal);
              } catch (error) {
                throw new Error(`Model ${change.id}: ${error instanceof Error ? error.message : 'Invalid script.'}`);
              }
            }
          }
          signal?.throwIfAborted();
          const problems = result.proposal
            ? proposalProblems(plan, applyProposal(plan, result.proposal), input.detectedObjects)
            : [];
          if (problems.length && !checked && attempt < 2) {
            // One round to fix what the plan check finds; then it ships with warnings.
            checked = { ...result, ...flagged(problems) };
            messages.push(
              { role: 'assistant', content: repairContext(raw) },
              {
                role: 'user',
                content: `The plan check found problems with that proposal:\n- ${problems.map((p) => p.text).join('\n- ')}\nReturn a complete corrected replacement, or return the same proposal and say in reply why it is right as asked. Return only the JSON object.`,
              },
            );
            continue;
          }
          return problems.length ? { ...result, ...flagged(problems) } : result;
        } catch (error) {
          signal?.throwIfAborted();
          const message = redactAISecrets(error instanceof Error ? error.message : 'Invalid model.');
          parsed = { reply: result.reply, error: message.slice(0, 1500), reason: message.split('\n')[0].slice(0, 180) };
        }
      }
      lastReply = parsed.reply ?? lastReply;
      reason = parsed.reason ?? reason;
      if (attempt < 2)
        messages.push(
          { role: 'assistant', content: repairContext(raw) },
          {
            role: 'user',
            content: `Your previous JSON or proposal failed validation. Correct the response and return only the JSON object. Re-emit complete code for any model you define. Exact error:\n${redactAISecrets(parsed.error)}`,
          },
        );
    }
    if (tools?.used) throw Error('The tool response could not be validated. The preview is unchanged.');
    if (checked) return checked;
    if (!lastReply)
      throw new Error('The model did not return usable JSON after two repair attempts. Retry your request.');
    return { reply: lastReply, issue: `The proposal could not be applied after two repair attempts. ${reason}` };
  },
};
