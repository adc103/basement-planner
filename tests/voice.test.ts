import { describe, it, expect, vi } from 'vitest';
import { defaultAIConfig, voiceModels } from '../src/ai/config';
import { encodeWav, SilenceDetector, spokenText, transcribe, VoicePlayback } from '../src/ai/voice';

describe('native voice',()=>{
  it('downmixes stereo and resamples to 16k PCM WAV',()=>{
    const wave=encodeWav([new Float32Array(480).fill(1),new Float32Array(480).fill(0)],48000);
    const v=new DataView(wave);
    expect(wave.byteLength).toBe(44+160*2);
    expect(v.getUint16(22,true)).toBe(1);expect(v.getUint32(24,true)).toBe(16000);expect(v.getUint16(34,true)).toBe(16);
    expect(v.getInt16(44,true)).toBe(16384);
  });
  it('waits for speech before auto-stopping and respects the hard cap',()=>{
    const d=new SilenceDetector();
    expect(d.update(0,2000)).toBe(false);
    expect(d.update(.1,2200)).toBe(false);
    expect(d.update(0,3400)).toBe(false);
    expect(d.update(.1,3450)).toBe(false);
    expect(d.update(0,4750)).toBe(true);
    expect(new SilenceDetector().update(0,30000)).toBe(true);
  });
  it('routes OpenRouter base64 JSON and OpenAI multipart with editable models',async()=>{
    const fetch=vi.fn<typeof globalThis.fetch>().mockImplementation(async()=>Response.json({text:'Place a chair'}));
    const wav=encodeWav([new Float32Array(160)],16000);
    const r={...defaultAIConfig('openrouter'),apiKey:'voice-test-key',sttModel:'custom/stt'};
    expect(await transcribe(r,wav,undefined,{fetch})).toBe('Place a chair');
    expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({model:'custom/stt',input_audio:{format:'wav',data:expect.stringMatching(/^UklGR/)}});
    const o={...defaultAIConfig('openai'),apiKey:'voice-test-key'};
    await transcribe(o,wav,undefined,{fetch});
    const form=fetch.mock.calls.find(([url])=>url==='https://api.openai.com/v1/audio/transcriptions')?.[1]?.body as FormData;
    expect(form.get('model')).toBe(voiceModels(o).sttModel);
    expect(form.get('file')).toMatchObject({name:'speech.wav',type:'audio/wav'});
  });
  it('cleans Markdown and reads dimensions naturally',()=>{
    expect(spokenText('# Size\n- **7\' 11"** wide\n- 1" tall')).toBe('Size. 7 feet 11 inches wide. 1 inch tall');
  });
  it('barge-in aborts an active speech request without playing it',async()=>{
    const playback=new VoicePlayback(), config={...defaultAIConfig('openai'),apiKey:'voice-test-key'};
    let canceled=false;
    const fetch=vi.fn<typeof globalThis.fetch>().mockImplementation((_url,init)=>new Promise((_resolve,reject)=>{
      init?.signal?.addEventListener('abort',()=>{canceled=true;reject(init.signal!.reason);},{once:true});
    }));
    const pending=playback.play(config,'Hello',{fetch});
    await vi.waitFor(()=>expect(fetch).toHaveBeenCalledOnce());playback.stop();
    await expect(pending).resolves.toBeUndefined();expect(canceled).toBe(true);
  });
  it('stops a playing audio element and revokes its object URL on barge-in', async()=>{
    const pause=vi.fn(),load=vi.fn(),removeAttribute=vi.fn(),play=vi.fn().mockResolvedValue(undefined);
    const audio={pause,load,removeAttribute,play,onended:null,onerror:null};
    vi.stubGlobal('Audio',function(){return audio;});
    const revoke=vi.spyOn(URL,'revokeObjectURL');
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'audio/mpeg'}}));
    const playback=new VoicePlayback();
    try{
      await playback.play({...defaultAIConfig('openrouter'),apiKey:'voice-test-key'},'A chair is 7 feet wide.',{fetch});
      expect(play).toHaveBeenCalledOnce();expect(playback.active).toBe(true);
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({model:'openai/gpt-4o-mini-tts',voice:'alloy',response_format:'mp3'});
      playback.stop();expect(pause).toHaveBeenCalledOnce();expect(revoke).toHaveBeenCalledOnce();expect(playback.active).toBe(false);
    }finally{playback.stop();revoke.mockRestore();vi.unstubAllGlobals();}
  });

});
