import { workerData } from 'node:worker_threads';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const { port, signal, bin } = workerData;
const flag = new Int32Array(signal);
const transport = new StdioClientTransport({ command: bin, args: ['mcp','stdio'], stderr: 'inherit', env: Object.fromEntries(Object.entries(process.env).filter(([,v])=>typeof v==='string')) });
const client = new Client({ name: 'basement-planner-ci', version: '1.0.0' });
let connected;
port.on('message', async ({ name, input, timeout }) => {
  let response;
  let sent = false;
  try {
    connected ??= client.connect(transport);
    await connected;
    sent = true;
    const reply = await client.callTool({ name, arguments: input ?? {} }, undefined, { timeout });
    if (reply.isError) throw Error('IWSDK MCP call failed: ' + (reply.content?.find((c) => c.type === 'text')?.text ?? '').slice(0, 300));
    // The public MCP interface returns JSON text and may prepend a tab warning.
    const payload = reply.structuredContent ?? reply.content?.filter(c=>c.type==='text').map(c=>{try{return JSON.parse(c.text);}catch{return null;}}).find(x=>x && typeof x==='object' && Object.keys(x).some(k=>k!=='_tab'));
    if (!payload || Array.isArray(payload) || typeof payload!=='object') throw Error('Unexpected MCP response');
    const { _tab, ...result } = payload;
    response = { result };
  } catch (e) { response = { error: String(e?.message ?? e), sent }; }
  port.postMessage(response);
  Atomics.store(flag,0,1);
  Atomics.notify(flag,0);
});
port.on('close',()=>{void client.close();});
