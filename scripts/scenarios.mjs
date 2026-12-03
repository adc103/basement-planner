// Run every emulator scenario in scripts/scenarios (or the ones named).
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
const names = process.argv.slice(2);
const all = readdirSync(new URL('./scenarios/', import.meta.url)).filter((f) => f.endsWith('.mjs'));
let failed = 0;
for (const f of all.filter((f) => !names.length || names.some((n) => f.includes(n)))) {
  console.log(`\n# ${f}`);
  try {
    execFileSync('node', [new URL(`./scenarios/${f}`, import.meta.url).pathname], { stdio: 'inherit', timeout: 600000 });
  } catch {
    failed++;
  }
}
process.exit(failed ? 1 : 0);
