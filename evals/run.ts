import { aiService, type AIProgress } from '../src/ai/service';
import type { AIConfig } from '../src/ai/config';
import type { ClientOptions } from '../src/ai/client';
import { applyProposal } from '../src/core/proposal';
import { evalBasement, evalViewer } from './basement';
import { EVAL_CASES, type EvalCase } from './cases';

export interface EvalResult {
  id: string;
  pass: boolean;
  /** Valid without a repair round. */
  firstTry: boolean;
  repairs: number;
  ms: number;
  problem: string;
  reply: string;
}

/** Run each case once against the configured model, one at a time. */
export async function runEvals(
  config: AIConfig,
  options: ClientOptions = {},
  cases: readonly EvalCase[] = EVAL_CASES,
  onResult?: (result: EvalResult) => void,
): Promise<EvalResult[]> {
  const results: EvalResult[] = [];
  for (const c of cases) {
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
        options,
      );
      const repairs = stages.filter((s) => s === 'repairing').length;
      let problem = answer.issue ?? '';
      if (!problem) {
        const after = answer.proposal ? applyProposal(plan, answer.proposal) : plan;
        problem = c.check(answer, after, plan, ids);
      }
      result = {
        id: c.id,
        pass: !problem,
        firstTry: !repairs && !answer.issue,
        repairs,
        ms: Math.round(performance.now() - started),
        problem,
        reply: answer.reply.slice(0, 200),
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
      };
    }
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
  return [
    `# AI eval: ${model}`,
    '',
    `Passed ${pass}/${results.length}; valid on the first try ${first}/${results.length}; median ${(median / 1000).toFixed(1)} s.`,
    '',
    '| Case | Result | Repairs | Seconds | Problem |',
    '| --- | --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.id} | ${r.pass ? 'pass' : 'FAIL'} | ${r.repairs} | ${(r.ms / 1000).toFixed(1)} | ${r.problem.replace(/\|/g, '/').slice(0, 120)} |`,
    ),
    '',
  ].join('\n');
}
