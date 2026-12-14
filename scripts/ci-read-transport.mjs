// Read-only, opt-in fast path. Never replay controller/scene mutations.
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
const READS = new Map([
  ['ecs find','ecs_find_entities'], ['ecs query','ecs_query_entity'],
  ['xr list-targets','xr_list_targets'], ['xr get-transform','xr_get_transform'],
  ['ui inspect','ui_inspect'],
]);
export function readTool(args) { return args.length===2 ? READS.get(args.join(' ')) : undefined; }
export function validRead(name, r) {
  if (!r || typeof r!=='object') return false;
  switch(name) {
    case 'ecs_find_entities': return Number.isInteger(r.total)&&Array.isArray(r.entities);
    case 'ecs_query_entity': return Array.isArray(r.components);
    case 'xr_list_targets': return Array.isArray(r.targets);
    case 'xr_get_transform': return !!r.position&&!!r.orientation;
    case 'ui_inspect': return !!r.panel&&Array.isArray(r.elements);
    default: return false;
  }
}
export function createReadTransport(bin) {
  const {port1,port2}=new MessageChannel();
  const signal=new SharedArrayBuffer(4), flag=new Int32Array(signal);
  const worker=new Worker(new URL('./ci-read-worker.mjs',import.meta.url),{workerData:{port:port2,signal,bin},transferList:[port2]});
  worker.unref();port1.unref();
  let closed=false, failure;
  worker.on('error', e=>{failure=e;});
  const close=()=>{if(!closed){closed=true;port1.close();void worker.terminate();}};
  return {
    close,
    read(name,input,timeout=60000) {
      if(closed||failure) throw Error('MCP read transport unavailable');
      Atomics.store(flag,0,0);
      port1.postMessage({name,input,timeout});
      const deadline=performance.now()+Math.min(timeout,15000);
      if(Atomics.wait(flag,0,0,Math.max(0,deadline-performance.now()))==='timed-out'){close();throw Error('MCP read timed out');}
      let reply;
      do {reply=receiveMessageOnPort(port1)?.message;if(!reply)Atomics.wait(flag,0,1,1);} while(!reply&&performance.now()<deadline);
      if(!reply||reply.error||!validRead(name,reply.result)){close();throw Error(reply?.error??'Invalid MCP read response');}
      return reply;
    },
  };
}
