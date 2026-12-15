import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, it, vi } from 'vitest';
import { normalizeAIConfig, type AIProvider } from '../src/ai/config';
import { evalReport, runEvals } from './run';

// Model scripts compile in a browser sandbox; here they are taken as given.
vi.mock('../src/plan/model-sandbox', () => ({ prepareModelScript: async () => undefined }));

/**
 * Real models against the eval cases. Needs a key, so it never runs in the
 * normal test suite:
 *   AI_EVAL_KEY=sk-... AI_EVAL_MODELS=deepseek/deepseek-v4.1-flash,anthropic/claude-sonnet-5.5 npm run eval
 * AI_EVAL_PROVIDER is openrouter (default), openai or custom (with
 * AI_EVAL_BASE_URL). Reports go to artifacts/ai-eval/.
 */
const key = process.env.AI_EVAL_KEY;
const provider = (process.env.AI_EVAL_PROVIDER ?? 'openrouter') as AIProvider;
const models = (process.env.AI_EVAL_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean);

describe.skipIf(!key || !models.length)('AI evals', () => {
  for (const model of models)
    it(model, { timeout: 30 * 60_000 }, async () => {
      const config = normalizeAIConfig({
        provider,
        model,
        apiKey: key,
        baseUrl: process.env.AI_EVAL_BASE_URL ?? '',
      });
      const results = await runEvals(config, {}, undefined, (r) =>
        console.log(`${r.pass ? 'pass' : 'FAIL'} ${r.id} (${(r.ms / 1000).toFixed(1)} s${r.repairs ? `, ${r.repairs} repairs` : ''}) ${r.problem}`),
      );
      const report = evalReport(model, results);
      mkdirSync('artifacts/ai-eval', { recursive: true });
      writeFileSync(`artifacts/ai-eval/${model.replace(/[^\w.-]+/g, '_')}.md`, report);
      writeFileSync(`artifacts/ai-eval/${model.replace(/[^\w.-]+/g, '_')}.json`, JSON.stringify(results, null, 2));
      console.log('\n' + report);
    });
});
