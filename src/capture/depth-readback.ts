// One shutter-only draw. XR owns the input texture and it expires with
// the frame. Copy into our own PBO before yielding, never wait on the GPU.
const vertex = `#version 300 es
out vec2 uv;
void main(){
  uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(uv*2.-1.,0.,1.);
}`;

type Depth={matrix:Float32Array;scale:number;array:boolean;layer:number;integer?:boolean;normalized?:boolean};
/**
 * The copying program, made once for each kind of texture and kept. Compiling one and waiting for it held up
 * the frame on every reading, so a measured outline stuttered each time it was checked again as you walked.
 */
const programs=new WeakMap<WebGL2RenderingContext,Map<string,WebGLProgram>>();
function copier(g:WebGL2RenderingContext,depth?:Depth):WebGLProgram{
  const made=programs.get(g)??new Map<string,WebGLProgram>();
  programs.set(g,made);
  const kind=depth?`depth${+!!depth.integer}${+!!depth.array}${+!!depth.normalized}`:'colour';
  const kept=made.get(kind);
  // Gone when the context was lost and came back.
  if(kept&&g.isProgram(kept))return kept;
  const fragment=`#version 300 es
precision highp float;
uniform highp ${depth?.integer?'u':''}${depth?.array?'sampler2DArray':'sampler2D'} src;
uniform mat4 transform;
uniform float scale;
uniform float layer;
in vec2 uv;
out vec4 outColor;
void main(){
  ${depth?`vec2 q=(transform*vec4(uv,0.,1.)).xy;
  if(any(lessThan(q,vec2(0.)))||any(greaterThanEqual(q,vec2(1.)))){outColor=vec4(0.);return;}
  float raw=float(texture(src,${depth.array?'vec3(q,layer)':'q'}).r);
  float mm=floor(raw*scale*1000.+.5);
  if(!(mm>0. && mm<15000.)) mm=0.;
  // Preserve raw uint16 in BA before the metric range check discards it.
  float bits=${depth.integer?'raw':depth.normalized?'floor(clamp(raw,0.,1.)*65535.+.5)':'0.'};
  outColor=vec4(mod(mm,256.),floor(mm/256.),mod(bits,256.),floor(bits/256.))/255.;`
  :'outColor=texture(src,vec2(uv.x,1.-uv.y));'}
}`;
  const p=g.createProgram();
  if(!p)throw Error('GPU allocation');
  try{
    for (const [type,code] of [[g.VERTEX_SHADER,vertex],[g.FRAGMENT_SHADER,fragment]] as const) {
      const s=g.createShader(type);
      if (!s) throw Error('GPU shader');
      g.shaderSource(s,code);g.compileShader(s);g.attachShader(p,s);g.deleteShader(s);
    }
    g.linkProgram(p);
    if (!g.getProgramParameter(p,g.LINK_STATUS)) throw Error('GPU link');
  }catch(e){g.deleteProgram(p);throw e;}
  made.set(kind,p);
  return p;
}

export function readTexture(g:WebGL2RenderingContext, source:WebGLTexture, w:number,h:number,
  signal:AbortSignal, depth?:Depth):Promise<Uint8Array> {
  const target=depth?.array?g.TEXTURE_2D_ARRAY:g.TEXTURE_2D;
  const state={
    read:g.getParameter(g.READ_FRAMEBUFFER_BINDING),draw:g.getParameter(g.DRAW_FRAMEBUFFER_BINDING),
    program:g.getParameter(g.CURRENT_PROGRAM),viewport:g.getParameter(g.VIEWPORT),
    active:g.getParameter(g.ACTIVE_TEXTURE),mask:g.getParameter(g.COLOR_WRITEMASK),
    pbo:g.getParameter(g.PIXEL_PACK_BUFFER_BINDING),vao:g.getParameter(g.VERTEX_ARRAY_BINDING),
    caps:[g.BLEND,g.DEPTH_TEST,g.STENCIL_TEST,g.SCISSOR_TEST,g.CULL_FACE,g.DITHER,g.RASTERIZER_DISCARD].map(c=>[c,g.isEnabled(c)] as const),
    packing:[g.PACK_ALIGNMENT,g.PACK_ROW_LENGTH,g.PACK_SKIP_PIXELS,g.PACK_SKIP_ROWS].map(c=>[c,g.getParameter(c)] as const)
  };
  g.activeTexture(g.TEXTURE0);
  const old2=g.getParameter(g.TEXTURE_BINDING_2D), oldArray=g.getParameter(g.TEXTURE_BINDING_2D_ARRAY);
  const oldSampler=g.getParameter(g.SAMPLER_BINDING);
  const tex=g.createTexture(), fb=g.createFramebuffer(), vao=g.createVertexArray();
  const sampler=g.createSampler(), buffer=g.createBuffer();
  let fence:WebGLSync|null=null;
  try {
    if (!tex||!fb||!vao||!sampler||!buffer) throw Error('GPU allocation');
    const p=copier(g,depth);
    g.bindTexture(g.TEXTURE_2D,tex);
    g.texStorage2D(g.TEXTURE_2D,1,g.RGBA8,w,h);
    g.bindFramebuffer(g.FRAMEBUFFER,fb);
    g.framebufferTexture2D(g.FRAMEBUFFER,g.COLOR_ATTACHMENT0,g.TEXTURE_2D,tex,0);
    if(g.checkFramebufferStatus(g.FRAMEBUFFER)!==g.FRAMEBUFFER_COMPLETE) throw Error('GPU framebuffer');
    for(const [c] of state.caps)g.disable(c);
    for(const [c] of state.packing)g.pixelStorei(c,c===g.PACK_ALIGNMENT?1:0);
    g.colorMask(true,true,true,true);g.viewport(0,0,w,h);g.bindVertexArray(vao);
    g.useProgram(p);
    g.bindTexture(target,source);
    g.samplerParameteri(sampler,g.TEXTURE_MIN_FILTER,g.NEAREST);
    g.samplerParameteri(sampler,g.TEXTURE_MAG_FILTER,g.NEAREST);
    g.samplerParameteri(sampler,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);
    g.samplerParameteri(sampler,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE);
    g.bindSampler(0,sampler);
    g.uniform1i(g.getUniformLocation(p,'src'),0);
    if(depth){
      g.uniformMatrix4fv(g.getUniformLocation(p,'transform'),false,depth.matrix);
      g.uniform1f(g.getUniformLocation(p,'scale'),depth.scale);
      g.uniform1f(g.getUniformLocation(p,'layer'),depth.layer);
    }
    g.drawArrays(g.TRIANGLES,0,3);
    g.bindBuffer(g.PIXEL_PACK_BUFFER,buffer);
    g.bufferData(g.PIXEL_PACK_BUFFER,w*h*4,g.STREAM_READ);
    g.readPixels(0,0,w,h,g.RGBA,g.UNSIGNED_BYTE,0);
    fence=g.fenceSync(g.SYNC_GPU_COMMANDS_COMPLETE,0);
    if(!fence)throw Error('GPU sync');
    g.flush();
  } finally {
    g.bindBuffer(g.PIXEL_PACK_BUFFER,state.pbo);
    g.bindFramebuffer(g.READ_FRAMEBUFFER,state.read);
    g.bindFramebuffer(g.DRAW_FRAMEBUFFER,state.draw);
    g.bindTexture(g.TEXTURE_2D,old2);g.bindTexture(g.TEXTURE_2D_ARRAY,oldArray);
    g.bindSampler(0,oldSampler);g.activeTexture(state.active);
    g.useProgram(state.program);g.bindVertexArray(state.vao);
    const v=state.viewport,m=state.mask;
    g.viewport(v[0],v[1],v[2],v[3]);g.colorMask(m[0],m[1],m[2],m[3]);
    for(const [c,on] of state.caps) if(on)g.enable(c);
    for(const [c,n] of state.packing)g.pixelStorei(c,n);
    g.deleteSampler(sampler);g.deleteTexture(tex);g.deleteFramebuffer(fb);g.deleteVertexArray(vao);
    if(!fence)g.deleteBuffer(buffer);
  }
  const sync=fence, deadline=performance.now()+750;
  return new Promise<Uint8Array>((resolve,reject)=>{
    const poll=()=>{
      if(signal.aborted||g.isContextLost())return reject(Error('Readback expired'));
      const status=g.clientWaitSync(sync,0,0);
      if(status===g.TIMEOUT_EXPIRED){
        if(performance.now()>deadline)return reject(Error('Readback expired'));
        setTimeout(poll,8);return;
      }
      if(status===g.WAIT_FAILED)return reject(Error('Readback failed'));
      const previous=g.getParameter(g.PIXEL_PACK_BUFFER_BINDING);
      try{
        const pixels=new Uint8Array(w*h*4);
        g.bindBuffer(g.PIXEL_PACK_BUFFER,buffer);
        g.getBufferSubData(g.PIXEL_PACK_BUFFER,0,pixels);
        resolve(pixels);
      }catch(e){reject(e);}finally{g.bindBuffer(g.PIXEL_PACK_BUFFER,previous);}
    };
    setTimeout(poll,8);
  }).finally(()=>{g.deleteSync(sync);g.deleteBuffer(buffer);});
}
