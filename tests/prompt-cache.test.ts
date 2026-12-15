import { describe, expect, it, vi } from 'vitest';
import { createAIClient } from '../src/ai/client';
import { defaultAIConfig, normalizeAIConfig } from '../src/ai/config';

const reply = () => Response.json({ choices: [{ message: { content: '{"reply":"ok"}' } }] });
const sent = async (config: Parameters<typeof createAIClient>[0]) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => reply());
  await createAIClient(config, { fetch }).complete([
    { role: 'system', content: 'The long fixed instructions.' },
    { role: 'user', content: 'Plan and request.' },
  ]);
  return JSON.parse(String(fetch.mock.calls[0]![1]?.body));
};

describe('prompt caching', () => {
  it('marks the system prompt as a cache breakpoint on OpenRouter', async () => {
    const { messages } = await sent({ ...defaultAIConfig('openrouter'), apiKey: 'sk-or-v1-testkey1234567890' });
    expect(messages[0]).toEqual({
      role: 'system',
      content: [{ type: 'text', text: 'The long fixed instructions.', cache_control: { type: 'ephemeral' } }],
    });
    expect(messages[1]).toEqual({ role: 'user', content: 'Plan and request.' });
  });
  it('leaves custom endpoints plain, since local servers may not take content arrays', async () => {
    const { messages } = await sent(normalizeAIConfig({ provider: 'custom', model: 'm', baseUrl: 'http://localhost:11434/v1' }));
    expect(messages[0]).toEqual({ role: 'system', content: 'The long fixed instructions.' });
  });
});

describe('thinking', () => {
  const openrouter = { ...defaultAIConfig('openrouter'), apiKey: 'sk-or-v1-testkey1234567890' };
  it('asks OpenRouter for low reasoning effort unless Thorough is chosen', async () => {
    expect((await sent(openrouter)).reasoning).toEqual({ effort: 'low' });
    expect((await sent(normalizeAIConfig({ ...openrouter, thinking: 'thorough' }))).reasoning).toBeUndefined();
    expect(normalizeAIConfig({ ...openrouter, thinking: 'quick' }).thinking).toBeUndefined();
  });
  it('sends no reasoning field to other providers', async () => {
    expect((await sent(normalizeAIConfig({ provider: 'custom', model: 'm', baseUrl: 'http://localhost:11434/v1' }))).reasoning).toBeUndefined();
  });
});
