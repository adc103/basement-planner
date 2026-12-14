// A deliberately narrow fast path: only an actual README-only PR merge diff.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export function docsOnly(paths) {
  return Array.isArray(paths) && paths.length===1 && paths[0]==='README.md';
}
export function prDocsOnly({event,parents,paths}) {
  return event==='pull_request' && parents.length===2 && docsOnly(paths);
}
function main(){
  let skip=false;
  try{
    const git=(...args)=>execFileSync('git',args,{encoding:'utf8',timeout:5000});
    const [, ...parents]=git('rev-list','--parents','-n','1','HEAD').trim().split(' ');
    const paths=git('diff','--name-only','--no-renames','-z','HEAD^1','HEAD').split('\0').filter(Boolean);
    skip=prDocsOnly({event:process.env.GITHUB_EVENT_NAME,parents,paths});
  }catch(e){console.warn('Cannot prove README-only change; run full emulator suite.');}
  console.log(skip?'README-only PR: keep standard checks, defer emulator verification to main.':'Full regression scope.');
  appendFileSync(process.env.GITHUB_OUTPUT,`docs_only=${skip}\n`);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)main();
