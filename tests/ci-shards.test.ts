import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Executable Node .mjs is shared with the dependency-free CI lookup.
import { emulatorShards } from '../scripts/ci-reuse.mjs';

describe('CI scenario coverage',()=>{
  it('parses all executable scenario scripts',()=>{
    for(const file of readdirSync('scripts/scenarios').filter(file=>file.endsWith('.mjs')))
      execFileSync(process.execPath,['--check','scripts/scenarios/'+file],{stdio:'pipe'});
  });
  it('runs every scenario exactly once across the matrix, with all independent see-through and AI workspace parts',()=>{
    const files = readdirSync('scripts/scenarios').filter(file=>file.endsWith('.mjs'));
    const expected = files.flatMap(file=>file==='see-through.mjs'
      ? [file+':geometry',file+':history'] : file==='ai-workspace.mjs'
      ? ['conversation','reasoning','artifacts','materials','colors','hidden','layout','camera','camera-monitor','attachments','workspace-grip','voice-camera','surfaces','surface-review','couch-move'].map(part=>file+':'+part) : file==='inspector.mjs' ? ['editing','hidden','hidden-edit'].map(part=>file+':'+part) : [file]).sort();
    const actual: string[] = [];
    for(let i=1;i<=emulatorShards;i++){
      const shard=execFileSync(process.execPath,['scripts/scenarios.mjs','--list',`--shard=${i}/${emulatorShards}`],{encoding:'utf8'});
      const labels=shard.match(/: (.*?) \(about /)?.[1]?.split(', ');
      expect(labels?.length).toBeGreaterThan(0);
      expect(labels!.filter(label=>label.startsWith('ai-workspace.mjs:')).length).toBeLessThanOrEqual(1);
      actual.push(...labels!);
    }
    expect(actual.sort()).toEqual(expected);
    const workflow=readFileSync('.github/workflows/test.yml','utf8');
    expect(workflow).toContain(`'${emulatorShards}/${emulatorShards}'`);
  });
});
