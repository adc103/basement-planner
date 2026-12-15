import { aiService, type AIProgress } from '../src/ai/service';
import type { AIConfig } from '../src/ai/config';
import type { ClientOptions } from '../src/ai/client';
import { applyProposal } from '../src/core/proposal';
import { evalBasement, evalViewer } from './basement';
import { EVAL_CASES, type EvalCase } from './cases';

/** What one case cost: summed over every request it took. */
export interface EvalUsage {
  calls: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  /** US dollars, when the provider reports it (OpenRouter does). */
  cost: number;
  /** Rounds spent fixing what the plan check found, apart from invalid-JSON repairs. */
  checkRounds: number;
}
const emptyUsage = (): EvalUsage => ({ calls: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, cost: 0, checkRounds: 0 });

/** Read the usage block from a JSON body or the last streamed chunk that has one. */
function addUsage(usage: EvalUsage, text: string) {
  const bodies = text.trimStart().startsWith('{') ? [text] : text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => l.slice(6));
  for (const body of bodies.reverse()) {
    let u: Record<string, unknown> | undefined;
    try {
      u = JSON.parse(body).usage;
    } catch {
      continue;
    }
    if (!u) continue;
    const n = (v: unknown) => (typeof v === 'number' ? v : 0);
    usage.promptTokens += n(u.prompt_tokens);
    usage.completionTokens += n(u.completion_tokens);
    usage.cachedTokens += n((u.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
    usage.cost += n(u.cost);
    return;
  }
}

/** A fetch that adds each request's usage to the current case. */
function metered(base: typeof fetch, current: () => EvalUsage): typeof fetch {
  return async (input, init) => {
    const usage = current();
    usage.calls++;
    if (String(init?.body ?? '').includes('The plan check found problems')) usage.checkRounds++;
    const response = await base(input, init);
    pending.push(response.clone().text().then((t) => addUsage(usage, t), () => undefined));
    return response;
  };
}
const pending: Promise<unknown>[] = [];

export interface EvalResult {
  id: string;
  pass: boolean;
  /** Valid without a repair round. */
  firstTry: boolean;
  repairs: number;
  ms: number;
  problem: string;
  reply: string;
  usage: EvalUsage;
  /** Plan-check warnings the answer shipped with. */
  warnings: string[];
  /** The proposal, for reading the JSON report. */
  proposal?: unknown;
}

/** Run each case once against the configured model, one at a time. */
export async function runEvals(
  config: AIConfig,
  options: ClientOptions = {},
  cases: readonly EvalCase[] = EVAL_CASES,
  onResult?: (result: EvalResult) => void,
): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  let usage = emptyUsage();
  const fetch = metered(options.fetch ?? globalThis.fetch.bind(globalThis), () => usage);
  for (const c of cases) {
    usage = emptyUsage();
    const { plan, ids } = evalBasement();
    const stages: AIProgress[] = [];
    const started = performance.now();
    let result: EvalResult;
    try {
      const answer = await aiService.ask(
        {
          config,
          plan,
          marks: [],
          selection: c.selection?.(ids) ?? null,
          prompt: c.prompt,
          viewer: evalViewer(c.lookingAt?.(ids) ?? null, ids.family),
          onProgress: (stage) => stages.push(stage),
        },
        { ...options, fetch },
      );
      const repairs = stages.filter((s) => s === 'repairing').length - usage.checkRounds;
      let problem = answer.issue ?? '';
      if (!problem) {
        const after = answer.proposal ? applyProposal(plan, answer.proposal) : plan;
        problem = c.check(answer, after, plan, ids);
      }
      result = {
        id: c.id,
        pass: !problem,
        firstTry: !repairs && !usage.checkRounds && !answer.issue,
        repairs,
        ms: Math.round(performance.now() - started),
        problem,
        reply: answer.reply.slice(0, 300),
        usage,
        warnings: answer.warnings ?? [],
        proposal: answer.proposal,
      };
    } catch (error) {
      result = {
        id: c.id,
        pass: false,
        firstTry: false,
        repairs: stages.filter((s) => s === 'repairing').length,
        ms: Math.round(performance.now() - started),
        problem: 'request failed: ' + (error instanceof Error ? error.message : String(error)),
        reply: '',
        usage,
        warnings: [],
      };
    }
    await Promise.all(pending.splice(0));
    results.push(result);
    onResult?.(result);
  }
  return results;
}

/** A Markdown report: the totals, then a row per case. */
export function evalReport(model: string, results: readonly EvalResult[]): string {
  const pass = results.filter((r) => r.pass).length;
  const first = results.filter((r) => r.firstTry).length;
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)]! : 0;
  const sum = (key: keyof EvalUsage) => results.reduce((t, r) => t + r.usage[key], 0);
  const prompt = sum('promptTokens');
  const cell = (text: string) => text.replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 160);
  return [
    `# AI eval: ${model}`,
    '',
    `Passed ${pass}/${results.length}; valid on the first try ${first}/${results.length}; median ${(median / 1000).toFixed(1)} s.`,
    `${sum('calls')} requests; ${prompt} tokens in (${prompt ? Math.round((100 * sum('cachedTokens')) / prompt) : 0}% cached), ` +
      `${sum('completionTokens')} out; $${sum('cost').toFixed(3)}; ${sum('checkRounds')} plan-check rounds; ` +
      `${results.filter((r) => r.warnings.length).length} answers shipped with warnings.`,
    '',
    '| Case | Result | Repairs | Check rounds | Seconds | Problem |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.pass ? 'pass' : 'FAIL'} | ${r.repairs} | ${r.usage.checkRounds} | ${(r.ms / 1000).toFixed(1)} | ${cell(r.problem)} |`,
    ),
    '',
    '## Replies',
    '',
    ...results.map((r) => `- **${r.id}**: ${cell(r.reply)}${r.warnings.length ? ` _(warnings: ${cell(r.warnings.join('; '))})_` : ''}`),
    '',
  ].join('\n');
}
