import { describe, it, expect, vi } from 'vitest';
import { defaultAIConfig, normalizeAIConfig, voiceModels } from '../src/ai/config';
import { encodeWav, wrapPcmAsWav, SilenceDetector, spokenText, transcribe, VoicePlayback } from '../src/ai/voice';

describe('native voice',()=>{
  it('uses provider-specific defaults, migrates the old OpenRouter default, and preserves custom voices', () => {
    const router = defaultAIConfig('openrouter');
    expect(voiceModels(router)).toEqual({sttModel:'openai/gpt-audio-mini',ttsModel:'google/gemini-3.8-flash-lite-tts',ttsVoice:'Zephyr'});
    for(const sttModel of ['openai/gpt-4o-mini-transcribe','gpt-4o-mini-transcribe','whisper-1'])expect(voiceModels({...router,sttModel}).sttModel).toBe('openai/gpt-audio-mini');
    expect(voiceModels({...router,sttModel:'custom/stt'}).sttModel).toBe('custom/stt');
    expect(voiceModels(defaultAIConfig('openai')).sttModel).toBe('gpt-4o-mini-transcribe');
    expect(voiceModels(defaultAIConfig('custom')).sttModel).toBe('gpt-4o-mini-transcribe');
    expect(voiceModels(normalizeAIConfig({...router,ttsModel:'openai/gpt-4o-mini-tts'}))).toEqual(voiceModels(router));
    expect(voiceModels({...router,ttsModel:'tts-1'})).toEqual(voiceModels(router));
    expect(voiceModels({...router,ttsModel:'google/gemini-2.5-flash-tts',ttsVoice:'Zephyr'})).toEqual(voiceModels(router));
    expect(voiceModels(defaultAIConfig('openai'))).toMatchObject({ttsModel:'gpt-4o-mini-tts',ttsVoice:'alloy'});
    expect(voiceModels(defaultAIConfig('custom'))).toMatchObject({ttsModel:'gpt-4o-mini-tts',ttsVoice:'alloy'});
    expect(voiceModels(normalizeAIConfig({...router,ttsModel:'google/custom-tts',ttsVoice:'  Kore  '}))).toMatchObject({ttsModel:'google/custom-tts',ttsVoice:'Kore'});
  });

  it('unlocks synchronously without reporting playback and reuses the same audio across delayed replies', async () => {
    const audio = {src:'',play:vi.fn().mockResolvedValue(undefined),pause:vi.fn(),load:vi.fn(),removeAttribute:vi.fn(),onended:null,onerror:null};
    const Audio = vi.fn(function(){return audio;});
    vi.stubGlobal('Audio',Audio);
    const changed = vi.fn(), playback = new VoicePlayback(changed);
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async()=>Response.json({choices:[{message:{audio:{data:'AQID'}}}]}));
    const config = {...defaultAIConfig('openrouter'),apiKey:'voice-test-key',ttsModel:'openai/gpt-audio-mini',ttsVoice:'Kore'};
    try {
      playback.unlock();
      expect(audio.play).toHaveBeenCalledOnce();
      expect(audio.src).toMatch(/^data:audio\/wav/);
      expect(playback.active).toBe(false);
      expect(changed).not.toHaveBeenCalled();
      playback.stop(); // The Send handler cancels pending work immediately after unlocking.
      expect(audio.pause).not.toHaveBeenCalled();
      await playback.play(config,'First response',{fetch});
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({model:'openai/gpt-audio-mini',audio:{voice:'Kore',format:'mp3'},modalities:['text','audio']});
      expect(audio.src).toMatch(/^blob:/);
      playback.stop();
      expect(playback.active).toBe(false);
      playback.unlock();
      await playback.play(config,'Second response',{fetch});
      expect(Audio).toHaveBeenCalledOnce();
      expect(audio.play).toHaveBeenCalledTimes(3);
    } finally {playback.stop();vi.unstubAllGlobals();}
  });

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
  it('routes OpenRouter WAV input through chat completions and returns only trimmed transcript',async()=>{
    const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({choices:[{message:{content:'  Place a chair.  \n'}}]}))
      .mockResolvedValueOnce(Response.json({choices:[]}));
    const wav=encodeWav([new Float32Array(160).fill(.1)],16000);
    const r={...defaultAIConfig('openrouter'),apiKey:'voice-test-key',sttModel:'custom/stt'};
    expect(await transcribe(r,wav,undefined,{fetch})).toBe('Place a chair.');
    expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body=JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body).toMatchObject({model:'custom/stt',stream:false,temperature:0,messages:[{role:'system',content:expect.stringMatching(/verbatim.*Never answer.*empty string/)},{role:'user',content:[{type:'input_audio',input_audio:{format:'wav',data:expect.stringMatching(/^UklGR/)}}]}]});
    const decoded=Uint8Array.from(atob(body.messages[1].content[0].input_audio.data),c=>c.charCodeAt(0));
    expect(decoded).toEqual(new Uint8Array(wav));
    expect(await transcribe(r,wav,undefined,{fetch})).toBe('');
  });
  it('filters empty markers and stock chat replies while preserving real speech', async () => {
    const config = { ...defaultAIConfig('openrouter'), apiKey: 'voice-test-key' };
    const wav = encodeWav([new Float32Array(160).fill(.1)], 16000);
    let content = '';
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () =>
      Response.json({ choices: [{ message: { content } }] }));
    for (content of ['""', '[silence]', '[inaudible]', 'No speech detected.', 'I cannot hear',
      "I'm sorry, but I can't hear the audio.", 'Hello! How can I help you today?']) {
      expect(await transcribe(config, wav, undefined, { fetch })).toBe('');
    }
    content = 'Can you paint the wall navy?';
    expect(await transcribe(config, wav, undefined, { fetch })).toBe(content);
  });
  it('skips the OpenRouter request for a digitally silent recording', async () => {
    const config = { ...defaultAIConfig('openrouter'), apiKey: 'voice-test-key' };
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await transcribe(config, encodeWav([new Float32Array(160)], 16000), undefined, { fetch })).toBe('');
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['openai','custom'] as const)('keeps multipart audio transcriptions for %s',async provider=>{
    const fetch=vi.fn<typeof globalThis.fetch>().mockImplementation(async()=>Response.json({text:'  Place a chair  '}));
    const wav=encodeWav([new Float32Array(160)],16000);
    const config={...defaultAIConfig(provider),apiKey:'voice-test-key',sttModel:'custom-transcribe',...(provider==='custom'?{baseUrl:'https://planner-ai-test.invalid/v1'}:{})};
    expect(await transcribe(config,wav,undefined,{fetch})).toBe('Place a chair');
    const request=fetch.mock.calls.find(([url])=>url===config.baseUrl+'/audio/transcriptions');
    expect(request).toBeDefined();
    const form=request?.[1]?.body as FormData;
    expect(form.get('model')).toBe('custom-transcribe');
    const file=form.get('file') as File;
    expect(file).toMatchObject({name:'speech.wav',type:'audio/wav'});
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(wav));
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
      await playback.play({...defaultAIConfig('openai'),apiKey:'voice-test-key'},'A chair is 7 feet wide.',{fetch});
      expect(play).toHaveBeenCalledOnce();expect(playback.active).toBe(true);
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({model:'gpt-4o-mini-tts',voice:'alloy',response_format:'mp3'});
      playback.stop();expect(pause).toHaveBeenCalledOnce();expect(revoke).toHaveBeenCalledOnce();expect(playback.active).toBe(false);
    }finally{playback.stop();revoke.mockRestore();vi.unstubAllGlobals();}
  });

});

it('wraps Gemini PCM in a RIFF WAV and routes dedicated TTS to speech',async()=>{
 const pcm=new Uint8Array([1,2,3,4]).buffer, wav=wrapPcmAsWav(pcm,24000), d=new DataView(wav);
 expect(new TextDecoder().decode(wav.slice(0,4))).toBe('RIFF');
 expect(d.getUint32(4,true)).toBe(40);expect(d.getUint32(24,true)).toBe(24000);expect(d.getUint32(28,true)).toBe(48000);expect(d.getUint32(40,true)).toBe(4);
 expect(new Uint8Array(wav.slice(44))).toEqual(new Uint8Array(pcm));
 const audio={src:'',play:vi.fn().mockResolvedValue(undefined),pause:vi.fn(),load:vi.fn(),removeAttribute:vi.fn()};
 vi.stubGlobal('Audio',vi.fn(function(){return audio;}));
 const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(pcm,{headers:{'content-type':'application/octet-stream'}}));
 const voice=new VoicePlayback();
 try{
 await voice.play({...defaultAIConfig('openrouter'),apiKey:'voice-test-key'},'Read this',{fetch});
 expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/audio/speech');
 expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({model:'google/gemini-3.8-flash-lite-tts',voice:'Zephyr',response_format:'pcm'});
 expect(audio.src).toMatch(/^blob:/);
 }finally{voice.dispose();vi.unstubAllGlobals();}
});
