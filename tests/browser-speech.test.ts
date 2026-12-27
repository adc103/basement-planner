import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserSpeech, browserSpeech, canSpeak, joinResults } from '../src/ai/browser-speech';
import { defaultAIConfig } from '../src/ai/config';
import * as voice from '../src/ai/voice';
import { WorkspaceVoice } from '../src/ui/workspace-voice';

class Fake {
  static all: Fake[] = [];
  onstart?: () => void; onend?: () => void; onspeechstart?: () => void;
  onresult?: (e: object) => void; onerror?: (e: object) => void;
  constructor() { Fake.all.push(this); }
  start() {}
  stop() { this.onend?.(); }
  abort() {}
  say(...parts: string[]) { this.onresult?.({ results: parts.map((transcript) => [{ transcript }]) }); }
}
const latest = () => Fake.all.at(-1)!;
beforeEach(() => {
  vi.useFakeTimers();
  Fake.all = [];
  browserSpeech.reset();
  vi.stubGlobal('webkitSpeechRecognition', Fake);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); browserSpeech.reset(); });

it('drops the repeated guesses Android reports, and keeps separate phrases', () => {
  const results = (...t: string[]) => t.map((transcript) => [{ transcript }]);
  expect(joinResults(results('make', 'make this', 'make this wall'))).toBe('make this wall');
  expect(joinResults(results('make this wall', ' nine feet tall'))).toBe('make this wall nine feet tall');
  expect(joinResults(results('a', 'add a door'))).toBe('a add a door');
});
it('ends on a pause after the last words', async () => {
  const heard = new BrowserSpeech().listen(new AbortController().signal, { askHere: true });
  latest().onstart!();
  latest().say('how wide');
  await vi.advanceTimersByTimeAsync(1000);
  latest().say('how wide is this');
  await vi.advanceTimersByTimeAsync(1000);
  expect(Fake.all).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(300);
  expect(await heard).toBe('how wide is this');
});
it('keeps listening while held, even if the recognizer ends by itself', async () => {
  const speech = new BrowserSpeech(), heard = speech.listen(new AbortController().signal, { hold: true });
  latest().onstart!();
  latest().say('move this');
  await vi.advanceTimersByTimeAsync(5000);
  latest().onend!();
  expect(Fake.all).toHaveLength(2);
  latest().onstart!();
  latest().say('two feet left');
  speech.finish();
  expect(await heard).toBe('move this two feet left');
});
it('stops when cancelled', async () => {
  const stop = new AbortController(), heard = new BrowserSpeech().listen(stop.signal);
  stop.abort();
  await expect(heard).rejects.toHaveProperty('name', 'AbortError');
});

function workspace() {
  vi.spyOn(voice.VoiceRecorder.prototype, 'record').mockResolvedValue(new Blob());
  vi.spyOn(voice, 'recordingToWav').mockResolvedValue(new ArrayBuffer(0));
  const transcribe = vi.spyOn(voice, 'transcribe').mockResolvedValue('from the provider');
  return { talk: new WorkspaceVoice(() => {}, () => {}), transcribe, config: defaultAIConfig('openrouter') };
}
it('uses the browser without calling the provider', async () => {
  const { talk, transcribe, config } = workspace(), heard = talk.listen(config, true);
  latest().onstart!();
  latest().say('add a door here');
  talk.finish();
  expect(await heard).toBe('add a door here');
  expect(transcribe).not.toHaveBeenCalled();
  expect(talk.busy).toBe(false);
});
it.each(['service-not-allowed', 'network', 'never starts'])('switches to the provider until a reload: %s', async (error) => {
  const { talk, config } = workspace(), retry = vi.fn();
  const heard = talk.listen(config, false, undefined, true, retry);
  if (error === 'never starts') await vi.advanceTimersByTimeAsync(4100);
  else latest().onerror!({ error });
  expect(await heard).toBe('from the provider');
  expect(retry).toHaveBeenCalledOnce();
  expect(await talk.listen(config, false)).toBe('from the provider');
  expect(Fake.all).toHaveLength(1);
});
it('hands over after hearing nothing twice, and reports a miss when the button was already let go', async () => {
  const { talk, transcribe, config } = workspace();
  for (let i = 0; i < 2; i++) {
    const heard = talk.listen(config, true);
    latest().onstart!();
    talk.finish();
    expect(await heard).toBe('');
  }
  expect(transcribe).not.toHaveBeenCalled();
  expect(await talk.listen(config, true)).toBe('from the provider');
});
it('lets a custom provider without a transcription model speak while the browser can', () => {
  const custom = defaultAIConfig('custom');
  expect(canSpeak(custom)).toBe(true);
  browserSpeech.fail('network');
  expect(canSpeak(custom)).toBe(false);
  expect(canSpeak({ ...custom, sttModel: 'whisper' })).toBe(true);
});
