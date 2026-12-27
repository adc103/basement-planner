import type { AIConfig } from './config.js';

/** The parts of the Web Speech API used here. TypeScript has no types for the recognizer itself. */
interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechGlobals = { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
const recognizer = () => {
  const g = globalThis as SpeechGlobals;
  return g.SpeechRecognition ?? g.webkitSpeechRecognition;
};

const START_MS = 4000; // No start by now: the browser has the API but nothing behind it.
const QUIET_MS = 10000; // Nothing heard at all.
const MAX_MS = 30000;
const FINAL_MS = 3000; // Wait for the last words after stopping.

/** The browser could not listen. The caller records for the provider instead. */
export class SpeechUnavailable extends Error {}

/** Why the browser's recognizer is no longer used on this page, if it isn't. */
let broken = '';
let misses = 0;
export const browserSpeech = {
  get ready() { return !broken && !!recognizer(); },
  get problem() { return broken; },
  fail(reason: string) { broken = reason; },
  /** Empty twice in a row can mean a recognizer that hears nothing, so the recorder gets the next turn. */
  heard(text: string) {
    misses = text ? 0 : misses + 1;
    if (misses >= 2) broken = 'heard nothing twice';
  },
  reset() { broken = ''; misses = 0; },
};
/** A custom provider may have no transcription model, so speaking there needs the browser. */
export function canTranscribe(config: AIConfig): boolean {
  return config.provider !== 'custom' || !!config.sttModel;
}
export function canSpeak(config: AIConfig): boolean {
  return browserSpeech.ready || canTranscribe(config);
}

/** Android can report each longer guess as its own final result. Keep only the longest of a run. */
export function joinResults(results: ArrayLike<ArrayLike<{ transcript: string }>>): string {
  const parts: string[] = [];
  for (let i = 0; i < results.length; i++) {
    const text = results[i]?.[0]?.transcript.trim();
    if (!text) continue;
    const last = parts.at(-1);
    if (last && (text + ' ').toLowerCase().startsWith(last.toLowerCase() + ' ')) parts.pop();
    parts.push(text);
  }
  return parts.join(' ');
}

export class BrowserSpeech {
  /** Rises while words are heard, for the microphone meter. */
  level = 0;
  private finishing = false;
  private stop?: () => void;

  finish(): void {
    this.finishing = true;
    this.stop?.();
  }

  /** Listen until a pause, or with hold until finish(). Resolves to the words, or '' if none. */
  listen(signal: AbortSignal, { hold = false, askHere = false } = {}): Promise<string> {
    const Recognizer = recognizer();
    if (!Recognizer) return Promise.reject(new SpeechUnavailable('not in this browser'));
    signal.throwIfAborted();
    this.finishing = false;
    const pauseMs = askHere ? 1200 : 1800;
    return new Promise<string>((resolve, reject) => {
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const after = (ms: number, run: () => void) => {
        const timer = setTimeout(run, ms);
        timers.add(timer);
        return timer;
      };
      // Words from earlier runs: the recognizer can end by itself while the button is held.
      let before = '', words = '', done = false, runStarted = 0;
      let pause: ReturnType<typeof setTimeout> | undefined, waiting: ReturnType<typeof setTimeout> | undefined;
      let current: Recognizer | undefined;
      const text = () => [before, words].filter(Boolean).join(' ');
      const settle = (end: () => void) => {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        signal.removeEventListener('abort', cancel);
        this.stop = undefined;
        this.level = 0;
        const old = current;
        if (old) {
          old.onstart = old.onend = old.onspeechstart = old.onresult = old.onerror = null;
          try { old.abort(); } catch { /* Already stopped. */ }
        }
        end();
      };
      const cancel = () => settle(() => reject(signal.reason));
      const fail = (reason: string) => settle(() => reject(new SpeechUnavailable(reason)));
      const complete = () => settle(() => resolve(text()));
      const stop = () => {
        this.finishing = true;
        after(FINAL_MS, complete);
        try { current?.stop(); } catch { complete(); }
      };
      const run = () => {
        const r = (current = new Recognizer());
        r.lang = navigator.language || 'en-US';
        r.continuous = true;
        r.interimResults = true;
        waiting = after(START_MS, () => fail('did not start'));
        r.onstart = () => {
          clearTimeout(waiting);
          runStarted = performance.now();
          if (this.finishing) stop();
        };
        r.onspeechstart = () => { this.level = 0.05; };
        r.onresult = (event) => {
          words = joinResults(event.results);
          this.level = 0.1;
          clearTimeout(pause);
          if (!hold && !this.finishing) pause = after(pauseMs, stop);
        };
        r.onerror = ({ error }) => {
          // Silence is an answer. Anything else, a blocked microphone included, is for the recorder to sort out.
          if (error !== 'no-speech' && error !== 'aborted') fail(error);
        };
        r.onend = () => {
          clearTimeout(waiting);
          if (!hold || this.finishing) return complete();
          if (performance.now() - runStarted < 300) return fail('stopped at once');
          before = text();
          words = '';
          run();
        };
        try { r.start(); } catch (error) { fail(error instanceof Error ? error.name : 'could not start'); }
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.stop = stop;
      after(MAX_MS, stop);
      if (!hold) after(QUIET_MS, () => { if (!text()) stop(); });
      run();
    });
  }
}
