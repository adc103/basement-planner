import { createProviderSDK, type ClientOptions } from './client.js';
import { voiceModels, type AIConfig } from './config.js';
import { chatBlocks } from '../ui/chat-format.js';

/** Resample/downmix recorded audio into a portable 16 kHz mono PCM WAV. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('No recorded audio.');
  const count = Math.floor(channels[0].length * 16000 / sampleRate);
  const buffer = new ArrayBuffer(44 + count * 2), view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0,'RIFF');view.setUint32(4,36+count*2,true);text(8,'WAVE');text(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  text(36,'data');view.setUint32(40,count*2,true);
  const ratio=sampleRate/16000;
  for(let i=0;i<count;i++){
    const at=i*ratio, end=Math.min(channels[0].length,Math.max(Math.floor(at)+1,Math.ceil((i+1)*ratio)));
    let total=0, weight=0;
    for(let j=Math.floor(at);j<end;j++){
      const w=Math.min(j+1,(i+1)*ratio)-Math.max(j,at);
      for(const c of channels)total+=(c[j]??0)*w;
      weight+=w*channels.length;
    }
    const v=Math.max(-1,Math.min(1,total/(weight||1)));
    view.setInt16(44+i*2,Math.round(v*(v<0?32768:32767)),true);
  }
  return buffer;
}
export class SilenceDetector {
  private speech = false;
  private lastSpeech = 0;
  constructor(private readonly threshold = .015, private readonly silenceMs = 1300, private readonly maximumMs = 30000) {}
  update(rms: number, elapsedMs: number): boolean {
    if (rms >= this.threshold) { this.speech = true; this.lastSpeech = elapsedMs; }
    return elapsedMs >= this.maximumMs || (this.speech && elapsedMs - this.lastSpeech >= this.silenceMs);
  }
}
export class VoiceRecorder {
  private recorder: MediaRecorder | null = null;
  private finishRequested = false;
  finish(): void {
    this.finishRequested = true;
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }
  async record(signal: AbortSignal): Promise<Blob> {
    this.finishRequested = false;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof AudioContext === 'undefined') {
      throw new Error('Microphone recording is unavailable in this browser. Type or use system dictation.');
    }
    signal.throwIfAborted();
    const stream = await navigator.mediaDevices.getUserMedia({audio:true});
    let context: AudioContext | undefined, timer: ReturnType<typeof setInterval> | undefined, abort: (()=>void) | undefined;
    const stopTracks = () => { for (const track of stream.getTracks()) track.stop(); };
    const stopEarly = () => {
      stopTracks();
      if (context && context.state !== 'closed') void context.close().catch(()=>{});
    };
    signal.addEventListener('abort', stopEarly, {once:true});
    try {
      signal.throwIfAborted();
      context = new AudioContext();
      const analyser=context.createAnalyser();analyser.fftSize=1024;
      context.createMediaStreamSource(stream).connect(analyser);
      await context.resume();
      signal.throwIfAborted();
      const recorder=new MediaRecorder(stream);this.recorder=recorder;
      const chunks: Blob[]=[];
      return await new Promise<Blob>((resolve,reject)=>{
        const detector=new SilenceDetector(), buffer=new Float32Array(analyser.fftSize), started=performance.now();
        abort=()=>{if(recorder.state==='recording')recorder.stop();reject(signal.reason);};
        signal.addEventListener('abort',abort,{once:true});
        recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
        recorder.onerror=()=>reject(new Error('The microphone could not record audio.'));
        recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType}));
        recorder.start();
        if(this.finishRequested)recorder.stop();
        timer=setInterval(()=>{
          analyser.getFloatTimeDomainData(buffer);
          let sum=0;for(let i=0;i<buffer.length;i++)sum+=buffer[i]*buffer[i];
          if(detector.update(Math.sqrt(sum/buffer.length),performance.now()-started)&&recorder.state==='recording')recorder.stop();
        },40);
      });
    } finally {
      if(timer!==undefined)clearInterval(timer);
      signal.removeEventListener('abort',stopEarly);
      if(abort)signal.removeEventListener('abort',abort);
      if(this.recorder?.state==='recording')this.recorder.stop();
      this.recorder=null;
      stopTracks();
      if(context && context.state !== 'closed') await context.close().catch(()=>{});
    }
  }
}
export async function recordingToWav(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  const context=new AudioContext();
  try {
    const decoded=await context.decodeAudioData(await blob.arrayBuffer());
    signal?.throwIfAborted();
    return encodeWav(Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i)),decoded.sampleRate);
  } finally { await context.close().catch(()=>{}); }
}
function base64(buffer: ArrayBuffer): string {
  const bytes=new Uint8Array(buffer);let text='';
  for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
export async function transcribe(config: AIConfig, wav: ArrayBuffer, signal?: AbortSignal, options?: ClientOptions): Promise<string> {
  const sdk=createProviderSDK(config,options),model=voiceModels(config).sttModel;
  const result=config.provider==='openrouter'
    ? await sdk.post<{text: string}>('/audio/transcriptions',{body:{model,input_audio:{data:base64(wav),format:'wav'}},signal})
    : await sdk.audio.transcriptions.create({file:new File([wav],'speech.wav',{type:'audio/wav'}),model},{signal});
  signal?.throwIfAborted();
  if(typeof result.text!=='string')throw new Error('The transcription provider did not return text.');
  return result.text.trim();
}
export function spokenText(text: string): string {
  return chatBlocks(text).filter(block=>block.kind!=='code').map(b=>b.text.replace(/^[-*]\s+/,'')).join('. ')
    .replace(/(\d+(?:\.\d+)?)\s*'\s*(\d+(?:\.\d+)?)\s*"/g,(_m,f,i)=>`${f} ${Number(f)===1?'foot':'feet'} ${i} ${Number(i)===1?'inch':'inches'}`)
    .replace(/(\d+(?:\.\d+)?)\s*'/g,(_m,f)=>`${f} ${Number(f)===1?'foot':'feet'}`)
    .replace(/(\d+(?:\.\d+)?)\s*"/g,(_m,i)=>`${i} ${Number(i)===1?'inch':'inches'}`);
}
export class VoicePlayback {
  constructor(private readonly onActive?: (active: boolean)=>void) {}
  private request?: AbortController;
  private audio?: HTMLAudioElement;
  private unlocked = false;
  private unlocking = false;
  private url?: string;
  private speech?: SpeechSynthesisUtterance;
  get active(): boolean {return !!(this.request||this.speech);}
  // Start an audible-capable (but silent) media element in the click's activation
  // window. Keep this same element for every later asynchronous voice reply.
  unlock(): void {
    if (this.unlocked || this.unlocking || this.url || typeof Audio === 'undefined') return;
    const audio = this.audio ??= new Audio();
    this.unlocking = true;
    audio.src = 'data:audio/wav;base64,UklGRsQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YaAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    void audio.play().then(() => {this.unlocked = true;}).catch(() => {
      // A gesture may not carry browser activation on every XR input mode; retry next click.
    }).finally(() => {this.unlocking = false;});
  }
  stop(): void {
    const wasActive=this.active;
    this.request?.abort();this.request=undefined;
    if(this.audio && this.url){this.audio.onended=this.audio.onerror=null;this.audio.pause();this.audio.removeAttribute('src');this.audio.load();}
    if(this.url){URL.revokeObjectURL(this.url);this.url=undefined;}
    if(this.speech){const speech=this.speech;this.speech=undefined;speech.onend=speech.onerror=null;globalThis.speechSynthesis?.cancel();}
    if(wasActive)this.onActive?.(false);
  }
  async play(config: AIConfig, reply: string, options?: ClientOptions): Promise<void> {
    this.stop();
    const input=spokenText(reply).slice(0,4000);
    if(!input)return;
    const controller=new AbortController();this.request=controller;this.onActive?.(true);
    try {
      const sdk=createProviderSDK(config,options);
      const { ttsModel, ttsVoice } = voiceModels(config);
      const response=await sdk.audio.speech.create({model:ttsModel,voice:ttsVoice,input,response_format:'mp3'},{signal:controller.signal});
      const blob=await response.blob();
      if(controller.signal.aborted)return;
      this.url=URL.createObjectURL(blob);
      const audio=this.audio ??= new Audio();
      audio.src=this.url;
      audio.onended=()=>{if(this.request===controller)this.stop();};
      audio.onerror=()=>{if(this.request===controller)this.stop();};
      await audio.play();
      this.unlocked = true;
    }catch(error){
      if(controller.signal.aborted)return;
      this.stop();
      if(config.provider==='custom'&&typeof SpeechSynthesisUtterance!=='undefined'&&globalThis.speechSynthesis){
        const speech=new SpeechSynthesisUtterance(input);this.speech=speech;this.onActive?.(true);
        speech.onend=speech.onerror=()=>{if(this.speech===speech){this.speech=undefined;this.onActive?.(false);}};
        speechSynthesis.speak(speech);
      }else throw error;
    }
  }
}
