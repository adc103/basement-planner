import { describe, expect, it } from 'vitest';
import { createAIClient, type CallBatch } from '../src/ai/client.js';
import { defaultAIConfig } from '../src/ai/config.js';

const config = { ...defaultAIConfig('openrouter'), apiKey: 'test-key' };
const tool = { type: 'function' as const, function: { name: 'runCode', parameters: {} } };
const call = { id: 'c1', type: 'function', function: { name: 'runCode', arguments: '{}' } };
const sse = (deltas: object[]) => new Response(
  deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });

describe('models that run code', () => {
  it('joins streamed reasoning so it can be sent back with the tool call', async () => {
    const fetch = async () => sse([
      { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'Fit the ' }] },
      { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'top.', signature: 'sig' }] },
      { reasoning_details: [{ type: 'reasoning.encrypted', index: 1, id: 'c1', data: 'abc' }] },
      { tool_calls: [{ index: 0, ...call }] },
    ]);
    const batch: CallBatch = { definitions: [tool], calls: [] };
    await createAIClient(config, { fetch }).complete([{ role: 'user', content: 'size?' }], undefined, 100, undefined, batch);
    expect(batch.calls).toHaveLength(1);
    expect(batch.reasoning).toEqual([
      { type: 'reasoning.text', index: 0, text: 'Fit the top.', signature: 'sig' },
      { type: 'reasoning.encrypted', index: 1, id: 'c1', data: 'abc' },
    ]);
  });

  it('gives a model without tool support the depth as text instead', async () => {
    const sent: { tools?: unknown; messages: { content: unknown }[] }[] = [];
    const fetch = async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return body.tools
        ? Response.json({ error: { message: 'This model does not support tools.' } }, { status: 400 })
        : sse([{ content: '{}' }]);
    };
    const batch: CallBatch = { definitions: [tool], calls: [], withoutTools: () => 'Depth readings for photo 0.' };
    await createAIClient(config, { fetch }).complete([{ role: 'user', content: 'size?' }], undefined, 100, undefined, batch);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.messages.at(-1)!.content).toBe('Depth readings for photo 0.');
  });
});
