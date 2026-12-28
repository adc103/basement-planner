import assert from 'node:assert/strict';

export default async function checkAISetup({ page, frame }) {
  const runtime = frame ?? page;
  await runtime.getByRole('tab', { name: 'AI Setup' }).click();
  const provider = runtime.getByLabel('Provider', { exact: true });
  const model = runtime.getByLabel('Model ID');
  const stt = runtime.getByLabel('Speech to text model');
  const tts = runtime.getByLabel('Voice reply model');
  const voice = runtime.getByLabel('Voice ID', { exact: true });
  const key = runtime.getByLabel('API key', { exact: true });
  const status = runtime.locator('#ai-connection-status');
  const save = runtime.getByRole('button', { name: 'Save AI settings' });
  const test = runtime.getByRole('button', { name: 'Test connection' });
  assert.equal(await provider.inputValue(), 'demo');
  assert.equal(await test.isVisible(), false);

  await provider.selectOption('openrouter');
  assert.equal(await runtime.getByRole('button', { name: 'Sign in with OpenRouter' }).isVisible(), true);
  assert.equal(await model.inputValue(), 'anthropic/claude-sonnet-5.6');
  assert.equal(await stt.inputValue(), 'openai/gpt-audio-mini');
  assert.equal(await tts.inputValue(), 'google/gemini-3.8-flash-lite-tts');
  assert.equal(await voice.inputValue(), 'Zephyr');
  await tts.fill('example-speech');
  assert.equal(await voice.inputValue(), 'alloy');
  await voice.fill('nova');
  await tts.fill('openai/gpt-audio-mini');
  assert.equal(await voice.inputValue(), 'nova');
  const thinking = runtime.getByLabel('Thinking', { exact: true });
  assert.equal(await thinking.inputValue(), 'quick');
  await thinking.selectOption('thorough');
  await key.fill('mock-openrouter-key');
  await save.click();
  assert.equal(JSON.parse(await runtime.evaluate(() => localStorage.getItem('bp:ai-config:v1'))).thinking, 'thorough');
  await runtime.getByRole('button', { name: 'Show key' }).click();
  assert.equal(await key.getAttribute('type'), 'text');
  await runtime.getByRole('button', { name: 'Hide key' }).click();
  assert.equal(await key.getAttribute('type'), 'password');
  await provider.selectOption('openai');
  assert.equal(await thinking.isVisible(), false);
  assert.equal(await model.inputValue(), 'gpt-4.1-mini');
  assert.equal(await key.inputValue(), '');
  assert.equal(await runtime.getByRole('button', { name: 'Sign in with OpenRouter' }).isVisible(), false);
  await provider.selectOption('custom');
  await runtime.getByLabel('Base URL').fill('https://planner-ai-test.invalid/v1');
  await model.fill('example-vision');
  await stt.fill('example-transcribe');
  await tts.fill('example-speech');
  await voice.fill('custom-voice');
  await key.fill('mock-custom-key');

  const endpoint = 'https://planner-ai-test.invalid/v1/chat/completions';
  let calls = 0;
  const intercept = async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'content-type, authorization' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    calls++;
    assert.equal(route.request().headers().authorization, 'Bearer mock-custom-key');
    assert.equal(route.request().postDataJSON().model, 'example-vision');
    await route.fulfill({ status: 200, headers, json: { choices: [{ message: { content: '{"ok":true}' } }] } });
  };
  await page.route(endpoint, intercept);
  try {
    await test.click();
    await status.filter({ hasText: 'Connection worked.' }).waitFor({ timeout: 8000 });
    assert.equal(calls, 1);
    await save.click();
    await status.filter({ hasText: 'AI settings saved and the connection works.' }).waitFor();
    const stored = await provider.evaluate((el) => el.ownerDocument.defaultView.localStorage.getItem('bp:ai-config:v1'));
    assert.deepEqual(JSON.parse(stored), { provider: 'custom', model: 'example-vision', baseUrl: 'https://planner-ai-test.invalid/v1', apiKey: 'mock-custom-key', sttModel:'example-transcribe', ttsModel:'example-speech', ttsVoice:'custom-voice' });
    await runtime.getByRole('button', { name: 'Clear key' }).click();
    assert.equal(await key.inputValue(), '');
    assert.equal(await provider.evaluate((el) => JSON.parse(el.ownerDocument.defaultView.localStorage.getItem('bp:ai-config:v1')).apiKey), undefined);
  } finally {
    await page.unroute(endpoint, intercept);
    await provider.selectOption('demo');
    await save.click();
  }
  await status.filter({ hasText: 'Local demo is active.' }).waitFor();
  return { providers: true, mockedConnection: true, demo: true };
}
