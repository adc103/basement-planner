import { createProviderSDK, type ClientOptions } from './client.js';
import { isLiveAI, voiceModels, type AIConfig } from './config.js';
import { chatBlocks } from '../ui/chat-format.js';

/** Resample/downmix recorded audio into a portable 16 kHz mono PCM WAV. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('No recorded audio.');
  const count = Math.floor((channels[0].length * 16000) / sampleRate);
  const buffer = new ArrayBuffer(44 + count * 2),
    view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, count * 2, true);
  const ratio = sampleRate / 16000;
  for (let i = 0; i < count; i++) {
    const at = i * ratio,
      end = Math.min(channels[0].length, Math.max(Math.floor(at) + 1, Math.ceil((i + 1) * ratio)));
    let total = 0,
      weight = 0;
    for (let j = Math.floor(at); j < end; j++) {
      const w = Math.min(j + 1, (i + 1) * ratio) - Math.max(j, at);
      for (const c of channels) total += (c[j] ?? 0) * w;
      weight += w * channels.length;
    }
    const v = Math.max(-1, Math.min(1, total / (weight || 1)));
    view.setInt16(44 + i * 2, Math.round(v * (v < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}
/** Wrap signed little-endian mono PCM in a standard RIFF/WAVE container. */
export function wrapPcmAsWav(pcm: ArrayBuffer, sampleRate = 24000): ArrayBuffer {
  if (!pcm.byteLength || pcm.byteLength % 2 || !Number.isInteger(sampleRate) || sampleRate <= 0)
    throw new Error('Invalid PCM audio');
  const buffer = new ArrayBuffer(44 + pcm.byteLength),
    view = new DataView(buffer);
  const write = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  new Uint8Array(buffer, 44).set(new Uint8Array(pcm));
  return buffer;
}
export class SilenceDetector {
  private speech = false;
  private lastSpeech = 0;
  constructor(
    private readonly threshold = 0.015,
    private readonly silenceMs = 1300,
    private readonly maximumMs = 30000,
  ) {}
  update(rms: number, elapsedMs: number): boolean {
    if (rms >= this.threshold) {
      this.speech = true;
      this.lastSpeech = elapsedMs;
    }
    return elapsedMs >= this.maximumMs || (this.speech && elapsedMs - this.lastSpeech >= this.silenceMs);
  }
}
/** Dictation allows time to compose. Wrist questions can finish earlier.
 * Held controller input always waits for release or the safety cap. */
export function recordingDetector(hold: boolean, askHere: boolean) {
  return new SilenceDetector(0.015, hold ? Infinity : askHere ? 900 : 1300);
}

export class VoiceRecorder {
  level = 0;
  private recorder: MediaRecorder | null = null;
  private finishRequested = false;
  finish(): void {
    this.finishRequested = true;
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }
  /**
   * Record until a pause after speech (or 30 s). With hold, a pause does not
   * end it: finish() does, as when a held talk button is released.
   */
  async record(signal: AbortSignal, { hold = false, askHere = false } = {}): Promise<Blob> {
    this.finishRequested = false;
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined' ||
      typeof AudioContext === 'undefined'
    ) {
      throw new Error('Microphone recording is unavailable in this browser. Type or use system dictation.');
    }
    signal.throwIfAborted();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    let context: AudioContext | undefined,
      timer: ReturnType<typeof setInterval> | undefined,
      abort: (() => void) | undefined;
    const stopTracks = () => {
      for (const track of stream.getTracks()) track.stop();
    };
    const stopEarly = () => {
      stopTracks();
      if (context && context.state !== 'closed') void context.close().catch(() => {});
    };
    signal.addEventListener('abort', stopEarly, { once: true });
    try {
      signal.throwIfAborted();
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      await context.resume();
      signal.throwIfAborted();
      const recorder = new MediaRecorder(stream);
      this.recorder = recorder;
      const chunks: Blob[] = [];
      return await new Promise<Blob>((resolve, reject) => {
        const detector = recordingDetector(hold, askHere),
          buffer = new Float32Array(analyser.fftSize),
          started = performance.now();
        abort = () => {
          if (recorder.state === 'recording') recorder.stop();
          reject(signal.reason);
        };
        signal.addEventListener('abort', abort, { once: true });
        recorder.ondataavailable = (e) => {
          if (e.data.size) chunks.push(e.data);
        };
        recorder.onerror = () => reject(new Error('The microphone could not record audio.'));
        recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
        recorder.start();
        if (this.finishRequested) recorder.stop();
        timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buffer);
          let sum = 0;
          for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
          this.level = Math.sqrt(sum / buffer.length);
          if (detector.update(this.level, performance.now() - started) && recorder.state === 'recording')
            recorder.stop();
        }, 40);
      });
    } finally {
      if (timer !== undefined) clearInterval(timer);
      signal.removeEventListener('abort', stopEarly);
      if (abort) signal.removeEventListener('abort', abort);
      if (this.recorder?.state === 'recording') this.recorder.stop();
      this.recorder = null;
      this.level = 0;
      stopTracks();
      if (context && context.state !== 'closed') await context.close().catch(() => {});
    }
  }
}
export async function recordingToWav(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    signal?.throwIfAborted();
    return encodeWav(
      Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i)),
      decoded.sampleRate,
    );
  } finally {
    await context.close().catch(() => {});
  }
}
function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
const TRANSCRIPT_PROMPT =
  'Return only a verbatim transcript of the spoken words in the audio. Never answer questions, greet, translate, or add commentary, labels, or formatting. If the clip is silent or unintelligible, return an empty string ("").';

function chatAudioTranscript(text: string): string {
  const transcript = text.trim();
  if (/^(?:""|\[?(?:silence|inaudible|unintelligible|no (?:speech|audio)(?: detected)?)\]?)[.!]?$/i.test(transcript))
    return '';
  // Chat-audio may respond with a stock assistant greeting or refusal when it cannot hear the clip.
  const greeting = /^(?:hello[!,. ]+|hi[!,. ]+)?how (?:can|may) i (?:help|assist)(?: you)?(?: today)?[?.!]*$/i;
  const refusal =
    /^(?:(?:i['’]m )?sorry[,!. ]+(?:but )?)?i (?:can(?:not|['’]t)|could not|couldn['’]t|am unable to) (?:hear|transcribe|understand)(?: (?:it|anything|any speech|any audio|(?:the|this|your) (?:audio|clip|words|voice|speech))(?: clearly)?)?(?:[.!?]|$)/i;
  if (greeting.test(transcript) || refusal.test(transcript)) return '';
  return transcript;
}

export async function transcribe(
  config: AIConfig,
  wav: ArrayBuffer,
  signal?: AbortSignal,
  options?: ClientOptions,
): Promise<string> {
  signal?.throwIfAborted();
  if (config.provider === 'openrouter' && wav.byteLength >= 44) {
    // recordingToWav emits canonical PCM with samples after the 44-byte header.
    // Skip digitally silent clips while leaving quiet speech for the provider.
    const header = new DataView(wav);
    if (
      header.getUint32(36) === 0x64617461 &&
      header.getUint32(40, true) === wav.byteLength - 44 &&
      !new Uint8Array(wav, 44).some((byte) => byte !== 0)
    )
      return '';
  }
  const sdk = createProviderSDK(config, options),
    model = voiceModels(config).sttModel;
  if (config.provider === 'openrouter') {
    const result = await sdk.chat.completions.create(
      {
        model,
        stream: false,
        temperature: 0,
        messages: [
          { role: 'system', content: TRANSCRIPT_PROMPT },
          { role: 'user', content: [{ type: 'input_audio', input_audio: { data: base64(wav), format: 'wav' } }] },
        ],
      },
      { signal },
    );
    signal?.throwIfAborted();
    const message = result.choices[0]?.message;
    return message?.refusal ? '' : chatAudioTranscript(message?.content ?? '');
  }
  const result = await sdk.audio.transcriptions.create(
    { file: new File([wav], 'speech.wav', { type: 'audio/wav' }), model },
    { signal },
  );
  signal?.throwIfAborted();
  if (typeof result.text !== 'string') throw new Error('The transcription provider did not return text.');
  return result.text.trim();
}
export function spokenText(text: string): string {
  return chatBlocks(text)
    .filter((block) => block.kind !== 'code')
    .map((b) => b.text.replace(/^[-*]\s+/, ''))
    .join('. ')
    // Expand architectural fractions before the general feet/inches rules.
    .replace(/(?:(\d+) )?(\d+)\/(2|4|8|16)"/g, (_m, whole, n, d) =>
      (Number(whole ?? 0) + Number(n) / Number(d)) + '"')
    .replace(
      /(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)\s*"/g,
      (_m, f, i) => `${f} ${Number(f) === 1 ? 'foot' : 'feet'} ${i} ${Number(i) === 1 ? 'inch' : 'inches'}`,
    )
    .replace(/(\d+(?:\.\d+)?)\s*'/g, (_m, f) => `${f} ${Number(f) === 1 ? 'foot' : 'feet'}`)
    .replace(/(\d+(?:\.\d+)?)\s*"/g, (_m, i) => `${i} ${Number(i) === 1 ? 'inch' : 'inches'}`);
}
export type VoicePlaybackStatus = { route: 'provider' | 'device' | 'error'; message: string };

export class VoicePlayback {
  constructor(
    private readonly onActive?: (active: boolean) => void,
    private readonly onStatus?: (status: VoicePlaybackStatus) => void,
  ) {}
  private request?: AbortController;
  private audio?: HTMLAudioElement;
  private spatial = false;
  private context?: AudioContext;
  private mediaSource?: MediaElementAudioSourceNode;
  private panner?: PannerNode;
  private unlocked = false;
  private unlocking = false;
  private url?: string;
  private speech?: SpeechSynthesisUtterance;
  private speechStartTimer?: ReturnType<typeof setTimeout>;
  get active(): boolean {
    return !!(this.request || this.speech);
  }
  enableSpatial(): void {
    this.spatial = true;
  }
  /** Position parameters are updated in-place using the headset's world pose. */
  spatialPose(
    source: { x: number; y: number; z: number },
    listener: { x: number; y: number; z: number },
    forward: { x: number; y: number; z: number },
    up: { x: number; y: number; z: number },
  ): void {
    const p = this.panner,
      l = this.context?.listener;
    if (!p || !l) return;
    try {
      if (p.positionX) {
        p.positionX.value = source.x;
        p.positionY.value = source.y;
        p.positionZ.value = source.z;
      } else p.setPosition(source.x, source.y, source.z);
      if (l.positionX) {
        l.positionX.value = listener.x;
        l.positionY.value = listener.y;
        l.positionZ.value = listener.z;
        l.forwardX.value = forward.x;
        l.forwardY.value = forward.y;
        l.forwardZ.value = forward.z;
        l.upX.value = up.x;
        l.upY.value = up.y;
        l.upZ.value = up.z;
      } else {
        l.setPosition(listener.x, listener.y, listener.z);
        l.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      }
    } catch {
      /* old or unavailable Web Audio remains stereo */
    }
  }
  private connectSpatial(audio: HTMLAudioElement): void {
    if (!this.spatial || this.context || typeof AudioContext === 'undefined') return;
    let context: AudioContext | undefined,
      panner: PannerNode | undefined,
      source: MediaElementAudioSourceNode | undefined;
    try {
      context = new AudioContext();
      panner = context.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 0.7;
      panner.rolloffFactor = 0.7;
      panner.connect(context.destination);
      source = context.createMediaElementSource(audio);
      source.connect(panner);
      this.context = context;
      this.panner = panner;
      this.mediaSource = source;
      void context.resume().catch(() => {});
    } catch {
      panner?.disconnect();
      source?.disconnect();
      if (context) void context.close().catch(() => {});
      // If a media element was bound to a dead context it cannot be rebound.
      if (source) {
        this.audio = undefined;
        this.unlocked = false;
      }
    }
  }
  dispose(): void {
    this.stop();
    this.mediaSource?.disconnect();
    this.panner?.disconnect();
    if (this.context) void this.context.close().catch(() => {});
    this.context = this.mediaSource = this.panner = undefined;
    this.audio?.pause();
    this.audio?.removeAttribute('src');
    this.audio?.load();
    this.audio = undefined;
    this.unlocked = false;
  }
  // Start an audible-capable (but silent) media element in the click's activation
  // window. Keep this same element for every later asynchronous voice reply.
  unlock(): void {
    if (this.unlocked || this.unlocking || this.url || typeof Audio === 'undefined') return;
    const audio = (this.audio ??= new Audio());
    this.connectSpatial(audio);
    if (this.context?.state === 'suspended') void this.context.resume().catch(() => {});
    this.unlocking = true;
    audio.src =
      'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    void audio
      .play()
      .then(() => {
        this.unlocked = true;
      })
      .catch(() => {
        // A gesture may not carry browser activation on every XR input mode; retry next click.
      })
      .finally(() => {
        this.unlocking = false;
      });
  }
  private clearAudio(): void {
    if (this.audio && this.url) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    if (this.url) {
      URL.revokeObjectURL(this.url);
      this.url = undefined;
    }
  }
  stop(): void {
    const wasActive = this.active;
    this.request?.abort();
    this.request = undefined;
    this.clearAudio();
    if (this.speechStartTimer !== undefined) clearTimeout(this.speechStartTimer);
    this.speechStartTimer = undefined;
    if (this.speech) {
      const speech = this.speech;
      this.speech = undefined;
      speech.onstart = speech.onend = speech.onerror = null;
      globalThis.speechSynthesis?.cancel();
    }
    if (wasActive) this.onActive?.(false);
  }
  private failure(controller: AbortController, providerReason: string, deviceReason: string): void {
    if (this.request !== controller || controller.signal.aborted) return;
    this.stop();
    this.onStatus?.({
      route: 'error',
      message: providerReason + '; ' + deviceReason + '. Check the speech model or device voice settings.',
    });
  }
  private device(controller: AbortController, input: string, providerReason: string): void {
    if (this.request !== controller || controller.signal.aborted || this.speech) return;
    this.clearAudio();
    if (typeof SpeechSynthesisUtterance === 'undefined' || !globalThis.speechSynthesis) {
      this.failure(controller, providerReason, 'device voice is unavailable');
      return;
    }
    try {
      const speech = new SpeechSynthesisUtterance(input);
      this.speech = speech;
      const current = () => this.request === controller && this.speech === speech;
      const announce = () => this.onStatus?.({ route: 'device', message: providerReason + '; using device voice.' });
      speech.onstart = () => {
        if (!current()) return;
        clearTimeout(this.speechStartTimer);
        this.speechStartTimer = undefined;
        announce();
      };
      speech.onend = () => {
        if (current()) this.stop();
      };
      speech.onerror = (event) => {
        if (current()) this.failure(controller, providerReason, 'device voice failed (' + event.error + ')');
      };
      this.speechStartTimer = setTimeout(() => {
        if (current()) this.failure(controller, providerReason, 'device voice did not start');
      }, 8000);
      globalThis.speechSynthesis.speak(speech);
      // Report the selected fallback immediately; onstart also confirms playback.
      if (current()) announce();
    } catch {
      this.failure(controller, providerReason, 'device voice could not start');
    }
  }
  async play(config: AIConfig, reply: string, options?: ClientOptions): Promise<void> {
    this.stop();
    const input = spokenText(reply).slice(0, 4000);
    if (!input) return;
    const controller = new AbortController();
    this.request = controller;
    this.onActive?.(true);
    if (!isLiveAI(config)) {
      this.device(controller, input, 'No live speech provider configured');
      return;
    }
    try {
      const sdk = createProviderSDK(config, options);
      const { ttsModel, ttsVoice } = voiceModels(config);
      let blob: Blob;
      if (config.provider === 'openrouter' && /^google\/.*-tts$/.test(ttsModel)) {
        const response = await sdk.audio.speech.create(
          { model: ttsModel, voice: ttsVoice, input, response_format: 'pcm' },
          { signal: controller.signal },
        );
        if (/json|text\//i.test(response.headers.get('content-type') ?? '')) throw new Error('Invalid PCM response');
        const pcm = await response.arrayBuffer();
        // Reject an error envelope even when the server forgot its content type.
        const prefix = new TextDecoder().decode(pcm.slice(0, 64)).trimStart();
        if (/^\{\s*"/.test(prefix)) throw new Error('Provider returned JSON instead of PCM');
        blob = new Blob([wrapPcmAsWav(pcm)], { type: 'audio/wav' });
      } else if (config.provider === 'openrouter') {
        const response = await sdk.chat.completions.create(
          {
            model: ttsModel,
            modalities: ['text', 'audio'],
            audio: { voice: ttsVoice, format: 'mp3' },
            stream: false,
            messages: [
              {
                role: 'system',
                content:
                  'Read the user-provided text aloud verbatim. Do not answer, paraphrase, translate, or add anything.',
              },
              { role: 'user', content: input },
            ],
          },
          { signal: controller.signal },
        );
        const data = response.choices[0]?.message.audio?.data;
        if (typeof data !== 'string' || !data) throw new Error('Missing provider audio');
        const binary = atob(data),
          bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        blob = new Blob([bytes], { type: 'audio/mpeg' });
      } else {
        const response = await sdk.audio.speech.create(
          { model: ttsModel, voice: ttsVoice, input, response_format: 'mp3' },
          { signal: controller.signal },
        );
        blob = await response.blob();
      }
      if (controller.signal.aborted || this.request !== controller) return;
      if (!blob.size || /json|text\//i.test(blob.type)) throw new Error('Invalid audio response');
      this.url = URL.createObjectURL(blob);
      const audio = (this.audio ??= new Audio());
      audio.src = this.url;
      audio.onended = () => {
        if (this.request === controller) this.stop();
      };
      audio.onerror = () => this.device(controller, input, 'Provider audio could not play');
      await audio.play();
      if (this.request !== controller || this.speech || controller.signal.aborted) return;
      this.unlocked = true;
      this.onStatus?.({ route: 'provider', message: 'Playing via provider voice.' });
    } catch (error) {
      if (controller.signal.aborted || this.request !== controller) return;
      const status = (error as { status?: number })?.status;
      const reason = status ? `Provider voice failed (HTTP ${status})` : 'Provider voice could not play';
      this.device(controller, input, reason);
    }
  }
}
