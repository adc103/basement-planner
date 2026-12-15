import { defineConfig } from 'vitest/config';

// Real-model evals (see evals/ai.eval.ts); separate from the unit tests.
export default defineConfig({
  test: { include: ['evals/**/*.eval.ts'], environment: 'node' },
});
