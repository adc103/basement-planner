import { expect,it } from 'vitest';
// @ts-expect-error Test-only native Node module.
import { docsOnly,prDocsOnly } from '../scripts/ci-scope.mjs';
it('skips only a proven README-only PR merge diff, never unknown or source changes',()=>{
  const base={event:'pull_request',parents:['a','b']};
  expect(prDocsOnly({...base,paths:['README.md']})).toBe(true);
  expect(prDocsOnly({...base,parents:['a'],paths:['README.md']})).toBe(false);
  for(const paths of [[],['src/index.ts'],['README.md','package-lock.json'],['AGENTS.md'],['public/readme.md'],['README.md','.github/workflows/test.yml']])expect(prDocsOnly({...base,paths})).toBe(false);
  for(const event of ['push','schedule','workflow_dispatch'])expect(prDocsOnly({...base,event,paths:['README.md']})).toBe(false);
  expect(docsOnly(null)).toBe(false);
});
