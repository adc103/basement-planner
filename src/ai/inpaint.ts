import { canInpaint,imageModelFor,normalizeAIConfig,type AIConfig } from './config.js';
export type InpaintSurface='floor'|'wall';
const DATA_URL=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;
/** Send only the masked orthographic scan image to the explicitly configured provider.
 * A rejected/malformed response is not an instruction to show a broken texture. */
export async function inpaintSurface(config:AIConfig,maskedDataUrl:string,surface:InpaintSurface,signal?:AbortSignal,fetcher:typeof fetch=fetch):Promise<Blob|null>{
 signal?.throwIfAborted();
 try{
  const cfg=normalizeAIConfig(config);if(!canInpaint(cfg)||maskedDataUrl.length>8_000_000||!DATA_URL.test(maskedDataUrl))return null;
  const res=await fetcher(cfg.baseUrl+'/chat/completions',{method:'POST',signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json',...(cfg.apiKey?{Authorization:'Bearer '+cfg.apiKey}:{})},body:JSON.stringify({
   model:imageModelFor(cfg),modalities:['image','text'],stream:false,messages:[{role:'user',content:[
    {type:'text',text:`This is a square orthographic scan of a ${surface}. Replace only the bright magenta mask with seamless matching ${surface} texture, grain, grout, baseboards and lighting. Keep the unmasked pixels, perspective, framing and aspect ratio unchanged. Return the edited image, without furniture or text.`},
    {type:'image_url',image_url:{url:maskedDataUrl}}
   ]}]
  })});
  signal?.throwIfAborted();if(!res.ok)return null;
  const json=await res.json(),message=json?.choices?.[0]?.message,url=message?.images?.[0]?.image_url?.url??(Array.isArray(message?.content)?message.content.find((p:unknown)=>typeof p==='object'&&p!==null&&'type' in p&&p.type==='image_url')?.image_url?.url:undefined);
  if(typeof url!=='string'||url.length>22_000_000)return null;
  const match=DATA_URL.exec(url);if(!match)return null;
  const binary=atob(match[2]),bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  signal?.throwIfAborted();return bytes.length?new Blob([bytes],{type:match[1]}):null;
 }catch(error){if(signal?.aborted)throw signal.reason??error;return null;}
}
