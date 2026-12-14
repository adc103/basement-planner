import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Plain Node JS; executed directly in the dependency-free CI gate.
import { findTestedTree, artifactName, emulatorShards } from '../scripts/ci-reuse.mjs';

const repo = 'adc103/basement-planner';
const first = 'a'.repeat(40), head = 'b'.repeat(40), tree = 'c'.repeat(40);
const run = { id: 1234, event: 'pull_request', status:'completed', conclusion:'success',
  head_sha:head, repository:{full_name:repo}, head_repository:{full_name:repo}, path:'.github/workflows/test.yml' };
const proof = { name: artifactName(tree), expired:false };
const jobs = ['checks','emulator (smoke)',...Array.from({length:emulatorShards},(_,i)=>`emulator (${i+1}/${emulatorShards})`)].map(name=>({name,status:'completed',conclusion:'success'}));
const lookup = (runs = [run], artifacts = [proof], reportedJobs = jobs) => vi.fn(async (url: string) =>
  url.includes('/workflows/') ? {workflow_runs:runs} : url.includes('/jobs?') ? {jobs:reportedJobs} : {artifacts});
const options = {repo,parents:[first,head],tree};

describe('reuse only a successful emulator-tested exact merge tree',()=>{
  it('reuses an identical tree from a green same-repository pull request', async()=>{
    const api=lookup();
    expect(await findTestedTree({...options,api})).toBe(1234);
    expect(api.mock.calls[0][0]).toContain('head_sha='+head);
    expect(api.mock.calls[1][0]).toContain('/runs/1234/artifacts');
  });
  it('does not reuse a directly pushed commit without verified PR association',async()=>{
    const api=lookup();
    expect(await findTestedTree({...options,parents:[first],api})).toBeNull();
    expect(api).not.toHaveBeenCalled();
  });
  it('reuses a squash merge only when GitHub associates the exact merged commit with its green PR', async()=>{
    const commit = 'd'.repeat(40);
    const pr = { state:'closed', merged_at:'2026-12-14', merge_commit_sha:commit,
      base:{ref:'main',repo:{full_name:repo}}, head:{sha:head,repo:{full_name:repo}} };
    const rest = lookup();
    const api = vi.fn(async (url:string)=>url.includes('/commits/') ? [pr] : rest(url));
    expect(await findTestedTree({...options,parents:[first],commit,api})).toBe(1234);
    expect(api.mock.calls[0][0]).toContain('/commits/'+commit+'/pulls');
    for (const invalid of [[], [{...pr,merge_commit_sha:first}], [{...pr,merged_at:null}],
      [{...pr,base:{...pr.base,ref:'other'}}], [{...pr,head:{...pr.head,repo:{full_name:'fork/repo'}}}], [pr,pr]]) {
      const invalidApi = vi.fn(async (url:string)=>url.includes('/commits/') ? invalid : rest(url));
      expect(await findTestedTree({...options,parents:[first],commit,api:invalidApi})).toBeNull();
    }
    const wrongTreeApi = vi.fn(async (url:string)=>url.includes('/commits/') ? [pr] : lookup([run],[])(url));
    expect(await findTestedTree({...options,parents:[first],commit,api:wrongTreeApi})).toBeNull();
  });
  it('does not reuse different trees, missing/expired proof, or unsuccessful runs',async()=>{
    for(const artifacts of [[],[{...proof,expired:true}],[{...proof,name:artifactName('d'.repeat(40))}]]){
      expect(await findTestedTree({...options,api:lookup([run],artifacts)})).toBeNull();
    }
    for(const candidate of [{...run,conclusion:'failure'}, {...run,status:'in_progress'}, {...run,event:'push'},
      {...run,head_sha:first}, {...run,head_repository:{full_name:'fork/repo'}}, {...run,path:'.github/workflows/other.yml'}]){
      expect(await findTestedTree({...options,api:lookup([candidate])})).toBeNull();
    }
  });
  it('does not trust green runs with skipped or missing emulator shards', async()=>{
    expect(await findTestedTree({...options,api:lookup([run],[proof],jobs.slice(0,-1))})).toBeNull();
    expect(await findTestedTree({...options,api:lookup([run],[proof],jobs.map((job,i)=>i===2?{...job,conclusion:'skipped'}:job))})).toBeNull();
  });
  it('falls back to the full suite on network/permission failures',async()=>{
    const api=vi.fn().mockRejectedValue(new Error('API unavailable'));
    expect(await findTestedTree({...options,api})).toBeNull();
  });
});
