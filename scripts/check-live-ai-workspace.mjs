// The emulator drives the headset controls. This companion script supplies
// deterministic provider replies and types through the physical keyboard path.
export default async function checkLiveAIWorkspace({ page, frame }) {
  const action = process.env.BP_SCENARIO_AI_ACTION;
  const prompt = process.env.BP_SCENARIO_AI_PROMPT;
  return (frame ?? page).evaluate(async ({ action, prompt }) => {
    if(action==='depth-roundtrip'){
      // Exercise the real scene graph and HUD canvases, including cleanup.
      const {MeasurementPreview}=await import('/src/ui/measurement-preview.ts');
      const {planSpace}=await import('/src/app/plan-space.ts');
      const {measurementPath}=await import('/src/core/measurement.ts');
      const before=new Set(planSpace.children);
      const preview=new MeasurementPreview();
      // The drawing sits in a holder that follows the shot's anchor.
      const holder=planSpace.children.find(child=>!before.has(child));
      const group=holder?.getObjectByName('AI measurements');
      try{
        const outline=[{x:0,y:0,z:18},{x:31,y:0,z:18},{x:32,y:30,z:18},{x:0,y:30,z:18}];
        preview.set(measurementPath(outline,true,'fitted',0));
        preview.update(true,false,planSpace);
        const labels=group?.getObjectByName('AI measurement labels');
        if(!group?.visible||preview.count!==5||preview.context()?.heightIn!==18||
            labels?.children.filter(c=>c.visible).length!==5)throw Error('Missing outline or height labels');
        const dots=group.children.filter(c=>c.geometry?.type==='SphereGeometry');
        if(dots.length!==33||dots.some(c=>c.visible))throw Error('Unexpected edit dots');
        const bounds=measurementPath(outline,true,'fitted',0);
        bounds.bounds=true;
        preview.set(bounds);
        preview.update(true,false,planSpace);
        const rods=group.children.filter(c=>c.geometry?.type==='CylinderGeometry');
        if(rods.filter(c=>c.visible).length!==12||labels.children.filter(c=>c.visible).length!==3)
          throw Error('Expected three dimensions and twelve box edges');
        preview.set(measurementPath(outline.slice(0,2)));
        preview.update(true,true,planSpace);
        if(rods.filter(c=>c.visible).length!==1||labels.children.filter(c=>c.visible).length!==1)throw Error('Stale measurement labels');
        if(dots.filter(c=>c.visible).length!==2)throw Error('Missing adjustment handles');
        preview.recall();
        if(preview.context()?.heightIn!==18)throw Error('Lost earlier object');
        preview.set();
        if(preview.active||group.visible)throw Error('Hidden object still visible');
        preview.reset();
        preview.recall();
        if(preview.active||preview.available)throw Error('Stale object after reset');
      }finally{preview.dispose();}
      if(holder?.parent)throw Error('Detached preview still in scene');
      // Exercise the production shader, fence, readback and state restoration
      // with real WebGL2. IWER itself runs with depth disabled in CI.
      const {readTexture}=await import('/src/capture/depth-readback.ts');
      const g=document.createElement('canvas').getContext('webgl2');
      const signal=new AbortController().signal;
      const texture=g.createTexture(),array=g.createTexture();
      const data=new Float32Array([.5,1,2.5,0]);
      g.bindTexture(g.TEXTURE_2D,texture);
      g.texImage2D(g.TEXTURE_2D,0,g.R32F,2,2,0,g.RED,g.FLOAT,data);
      g.bindTexture(g.TEXTURE_2D_ARRAY,array);
      g.texImage3D(g.TEXTURE_2D_ARRAY,0,g.R32F,2,2,2,0,g.RED,g.FLOAT,new Float32Array([0,0,0,0,...data]));
      g.enable(g.SCISSOR_TEST);g.enable(g.BLEND);g.viewport(1,2,13,17);
      g.activeTexture(g.TEXTURE1);
      const matrix=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
      const runs=[];
      let unityScale=false;
      const component=g.createTexture();
      let projected=false;
      const integer=g.createTexture(),stereo=g.createTexture();
      g.activeTexture(g.TEXTURE0);
      const raw=new Uint16Array([500,1000,2500,0]);
      g.bindTexture(g.TEXTURE_2D,integer);
      g.texImage2D(g.TEXTURE_2D,0,g.R16UI,2,2,0,g.RED_INTEGER,g.UNSIGNED_SHORT,raw);
      g.bindTexture(g.TEXTURE_2D_ARRAY,stereo);
      g.texImage3D(g.TEXTURE_2D_ARRAY,0,g.R16UI,2,2,2,0,g.RED_INTEGER,g.UNSIGNED_SHORT,new Uint16Array([0,0,0,0,...raw]));
      g.bindTexture(g.TEXTURE_2D,texture);g.bindTexture(g.TEXTURE_2D_ARRAY,array);g.activeTexture(g.TEXTURE1);
      try{
        for(const uint of [false,true])for(const layered of [false,true]){
          const src=uint?(layered?stereo:integer):(layered?array:texture);
          const bytes=await readTexture(g,src,2,2,signal,{matrix,scale:uint?.001:1,array:layered,layer:1,integer:uint});
          runs.push([0,4,8,12].map(i=>bytes[i]+256*bytes[i+1]));
        }
        const unity=await readTexture(g,stereo,2,2,signal,{matrix,scale:1,array:true,layer:1,integer:true});
        unityScale=[0,4,8,12].map(i=>unity[i+2]+256*unity[i+3]).join(',')==='500,1000,2500,0';
        g.activeTexture(g.TEXTURE0);
        g.bindTexture(g.TEXTURE_2D_ARRAY,component);
        const depthValue=Math.round(65535*(1/.1-1/2)/(1/.1-1/100));
        g.texImage3D(g.TEXTURE_2D_ARRAY,0,g.DEPTH_COMPONENT16,2,2,2,0,g.DEPTH_COMPONENT,g.UNSIGNED_SHORT,new Uint16Array(8).fill(depthValue));
        g.bindTexture(g.TEXTURE_2D_ARRAY,array);
        g.activeTexture(g.TEXTURE1);
        const d16=await readTexture(g,component,2,2,signal,{matrix,scale:1,array:true,layer:0,normalized:true});
        projected=[0,4,8,12].every(i=>Math.abs(d16[i+2]+256*d16[i+3]-depthValue)<=1);
        const restored=g.getParameter(g.ACTIVE_TEXTURE)===g.TEXTURE1&&g.isEnabled(g.SCISSOR_TEST)&&
          g.isEnabled(g.BLEND)&&g.getParameter(g.VIEWPORT).join(',')==='1,2,13,17'&&!g.getParameter(g.PIXEL_PACK_BUFFER_BINDING);
        g.activeTexture(g.TEXTURE0);
        return {runs,unityScale,projected,restored:restored&&g.getParameter(g.TEXTURE_BINDING_2D)===texture&&g.getParameter(g.TEXTURE_BINDING_2D_ARRAY)===array,error:g.getError()};
      } finally {
        g.deleteTexture(component);g.deleteTexture(integer);g.deleteTexture(stereo);g.deleteTexture(texture);g.deleteTexture(array);g.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
    if (action === 'surface-state') {
      const {appContext}=await import('/src/app/context.ts');
      const {store,review}=appContext().session;
      const color=plan=>plan?.materials[plan.walls.find(w=>w.id===prompt)?.materialId]?.baseColor??null;
      return {active:!!review.activeProposal,committedColor:color(store.plan),previewColor:color(review.previewPlan),brief:store.plan.designBrief,kept:review.keptCount,fade:review.comparisonFade,previewWidth:review.previewPlan?.fixtures.find(f=>f.id==='surface-table')?.width,committedWidth:store.plan.fixtures.find(f=>f.id==='surface-table')?.width,previewFloor:review.previewPlan?.settings.defaultFloorFinish};
    }
    if (action === 'type' || action === 'status') {
      const {keyboardSnapshot}=await import('/src/ui/workspace-keyboard.ts');
      if(action==='type'){
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'Clear'}));
        for(const key of prompt??'')window.dispatchEvent(new KeyboardEvent('keydown',{key}));
        return {typed:keyboardSnapshot().text};
      }
      const keyboard=keyboardSnapshot();
      return {calls:window.plannerAIScenario.calls,transcript:keyboard.text,focused:keyboard.visible,voiceReplies:JSON.parse(localStorage.getItem('bp:ai-workspace')??'{}').voiceReplies===true};
    }
    if(action==='attach-files'){
      const input=document.getElementById('ai-file-input'),data=new DataTransfer();
      data.items.add(new File(['temporary note'],'remove-me.txt',{type:'text/plain'}));
      data.items.add(new File(['Wall,Length\nA,96'],'takeoff.csv',{type:'text/csv'}));
      const canvas=document.createElement('canvas');canvas.width=20;canvas.height=20;canvas.getContext('2d').fillRect(0,0,20,20);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      data.items.add(new File([blob],'floor.png',{type:'image/png'}));
      input.files=data.files;input.dispatchEvent(new Event('change'));return {ok:true};
    }
    if (action === 'camera-enable') {
      const prefs = JSON.parse(localStorage.getItem('bp:ai-workspace') ?? '{}');
      localStorage.setItem('bp:ai-workspace', JSON.stringify({...prefs,camera:true}));
      return { enabled:true };
    }
    if (action === 'camera-fail-next') { window.plannerAIScenario.failPhoto = true; return { ok:true }; }
    if (action === 'loading-fixture') return window.plannerAIScenario.loadingFixture();
    if (action === 'preview-fixture') return window.plannerAIScenario.previewFixture();
    if (action === 'presence') return window.plannerAIScenario.presence();
    if (action === 'finish-reasoning') {
      const finish=window.plannerAIScenario.finishReasoning;
      if (!finish) throw Error('No pending reasoning stream');
      finish();
      return {finished:true};
    }
    if (action === 'marks') return window.plannerAIScenario.markStatus();
    if(action==='couch-move')return window.plannerAIScenario.couchMove();
    if(action==='seed-couch-move')return window.plannerAIScenario.seedCouchMove();
    if(action==='hidden')return window.plannerAIScenario.hidden();
    if(action==='seed-hidden-finish')return window.plannerAIScenario.seedHiddenFinish();
    if(action==='seed-color-cutout')return window.plannerAIScenario.seedColorCutout();
    if(action==='wall-colors')return window.plannerAIScenario.wallColors();
    if(action==='materials')return window.plannerAIScenario.materials();
    if (action === 'phase-two') return window.plannerAIScenario.phaseTwo();
    if (action === 'unnamed-floor') return window.plannerAIScenario.unnamedFloor();
    if (action === 'seed-floor') return window.plannerAIScenario.seedFloor();
    if (action === 'restore') {
      window.plannerAIScenario?.restore();
      return { restored: true };
    }
    if (action === 'check-sandbox') {
      const { prepareModelScript, executeModelScript } = await import('/src/plan/model-sandbox.ts');
      const isolated = await executeModelScript('if(typeof localStorage!=="undefined" || typeof parent!=="undefined") throw Error("parent storage exposed"); add(new THREE.BoxGeometry(1,1,1));');
      let timedOut=false, rejectedOverflow=false;
      try {await executeModelScript('while(true){}', undefined, 300);} catch(e){timedOut=/timed out/i.test(e.message);}
      try {await prepareModelScript({kind:'script',bounds:[20,20,20],code:'for(let i=0;i<20;i++) add(new THREE.SphereGeometry(10,48,32))'});} catch(e){rejectedOverflow=/25,000 triangles/.test(e.message);}
      if(isolated.length!==1||!timedOut||!rejectedOverflow) throw Error('Sandbox budget or opaque-origin isolation failed');
      return { isolated: true, timedOut, rejectedOverflow };
    }
    if (action === 'install' && window.plannerAIScenario) return { installed: true };
    if (action !== 'install') throw new Error('Unknown AI scenario action');

    // Load Vite modules while the browser is idle, before the immersive session.
    const { planSpace } = await import('/src/app/plan-space.ts');
    const { appContext } = await import('/src/app/context.ts');
    const { captureService } = await import('/src/capture/capture-service.ts');
    const { addWallBetween, addCutout, placeFixture, updateFixture } = await import('/src/core/ops.ts');
    const { editTarget } = await import('/src/app/edit-target.ts');
    if (window.plannerAIScenario) return { installed: true };
    const baseUrl = 'https://planner-live-ai-test.invalid/v1';
    const key = 'bp:ai-config:v1';
    const saved = localStorage.getItem(key);
    const originalFetch = window.fetch;
    const originalPhoto = captureService.takePhoto, originalPreview=captureService.openPhotoPreview;
    captureService.openPhotoPreview=async signal=>{
      signal.throwIfAborted();
      const canvas=document.createElement('canvas');canvas.width=168;canvas.height=104;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#927356';ctx.fillRect(0,0,168,104);
      const stream=canvas.captureStream(5),video=document.createElement('video');
      const stop=()=>{stream.getTracks().forEach(t=>t.stop());video.pause();video.srcObject=null;};
      signal.addEventListener('abort',stop,{once:true});video.muted=true;video.playsInline=true;video.srcObject=stream;
      try{const ready=video.play();ctx.fillRect(0,0,168,104);stream.getVideoTracks()[0]?.requestFrame?.();await ready;signal.throwIfAborted();return video;}catch(error){stop();throw error;}
    };
    const prefsKey = 'bp:ai-workspace';
    const savedPrefs = localStorage.getItem(prefsKey);
    localStorage.setItem(prefsKey, JSON.stringify({...JSON.parse(savedPrefs??'{}'), camera:false,compact:false}));
    let photoSerial = 0;
    // Deterministic camera source. Exercise the real JPEG decoding, texture,
    // camera and attachment paths without requiring an emulator camera.
    captureService.takePhoto = async (signal, annotate) => {
      signal.throwIfAborted();
      if (window.plannerAIScenario.failPhoto) {
        window.plannerAIScenario.failPhoto = false;
        throw new Error('Mock camera unavailable');
      }
      const canvas = document.createElement('canvas');
      canvas.width = 168; canvas.height = 104;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = ['#996633','#226699','#448855','#775599'][photoSerial++ % 4];
      ctx.fillRect(0,0,canvas.width,canvas.height);
      annotate(ctx);
      const {photoJPEG}=await import('/src/capture/photo-jpeg.ts');
      const blob=await photoJPEG(canvas,signal);
      signal.throwIfAborted();
      return blob;
    };
    const calls = [];
    localStorage.setItem(key, JSON.stringify({ provider: 'custom', apiKey: 'mock-scenario-key', baseUrl, model: 'mock-vision', sttModel: 'mock-transcription' }));
    window.plannerAIScenario = {
      calls,
      presence(){
        let root=planSpace;while(root.parent)root=root.parent;
        const presence=root.getObjectByName('AI spatial presence');
        const hud=presence?.getObjectByName('DimensionHUD');
        return {focus:!!presence?.visible&&!!presence.getObjectByName('AI focus 0')?.visible,
          diff:!!presence?.visible&&!!hud?.getObjectByName('DimensionHUD-5')?.visible};
      },
      async loadingFixture() {
      const { session } = appContext();
      const { review, store } = session;
      const base = store.plan;
      if(review.activeProposal) throw Error('Expected no active review before loading test');
      const id='loading-preview-fixture', assetId='loading-preview-model';
      const waitFor = async (predicate, timeout=5000)=>{
        const end=performance.now()+timeout;
        do { const value=predicate(); if(value)return value; await new Promise(r=>setTimeout(r,15)); } while(performance.now()<end);
        return null;
      };
      try {
        // Seed a valid but unprepared custom model exactly as a loaded review
        // would. The placeholder appears at the same sync that starts the
        // compile, so a short busy second shows it; a long one risks the 5 s
        // sandbox timeout on a slow runner (sandbox start-up counts too).
        review.propose(base,{summary:'Pending furniture preview',changes:[
          {kind:'defineModel',id:assetId,model:{kind:'script',bounds:[24,18,30],code:'const until=Date.now()+1000; while(Date.now()<until){}; add(new THREE.BoxGeometry(24,18,30).translate(0,0,15),{color:"#886644",finish:"wood"});'}},
          {kind:'placeFixture',fixture:{id,assetId,kind:'new',shape:'box',category:'table',x:25,y:-75,z:0,width:24,depth:18,height:30,yaw:.25,attachment:{kind:'floor'}}}
        ]});
        // The placeholder appears at the first fixture sync after the proposal,
        // which can take several seconds on a slow CI runner; compiling only
        // starts there, so a longer wait cannot miss it.
        const pending=await waitFor(()=>planSpace.getObjectByName('FixtureLoading:'+id),20000);
        if(!pending){
          // Say what the fixture became instead, so a CI failure explains itself.
          const names=[];planSpace.traverse(o=>{if(o.name.endsWith(':'+id))names.push(o.name);});
          return {placeholder:false,names,inPreview:!!review.previewPlan?.fixtures.some(f=>f.id===id),model:!!review.previewPlan?.models?.[assetId]};
        }
        const fill=pending.getObjectByName('Loading fixture fill');
        const before={position:pending.position.toArray(),yaw:pending.rotation.y,size:fill?.scale.toArray(),opacity:fill?.material.opacity,outline:!!pending.getObjectByName('Loading fixture outline')};
        // Edit using the exact transactional target that controller grip
        // uses; move without touching the model definition or worker job.
        editTarget().edit('Move pending fixture', d=>updateFixture(d,id,{x:42,y:-80,yaw:.75,width:32}));
        const moved=review.previewPlan?.fixtures.find(f=>f.id===id);
        // The swap waits for the next fixture sync too (slow on CI, as above).
        const compiled=await waitFor(()=>planSpace.getObjectByName('FixtureModel:'+id),20000);
        const mesh=compiled?.children.find(c=>c.userData.finish!==undefined);
        return {placeholder:true,before,moved,compiled:!!mesh,after:compiled&&{position:compiled.position.toArray(),yaw:compiled.rotation.y,scale:mesh?.scale.toArray()},
          placeholderRemoved:!planSpace.getObjectByName('FixtureLoading:'+id),committed:store.plan!==base};
      } finally { review.discard(); }
      },
      previewFixture() {
        const {session}=appContext();
        return {committed:session.store.plan.fixtures.find(f=>f.id==='nearby-table')??null,
          preview:session.review.previewPlan?.fixtures.find(f=>f.id==='nearby-table')??null,active:!!session.review.activeProposal};
      },
      markStatus() {
        const mesh = planSpace.getObjectByName('AI saved marks');
        const pos=mesh?.geometry.getAttribute('position');let maxX=-Infinity;for(let i=0;i<(pos?.count??0);i++)maxX=Math.max(maxX,pos.getX(i));
        return { vertices: pos?.count??0, visible: mesh?.visible && mesh?.parent?.visible, maxX };
      },
      seedFloor() {
        const { session } = appContext();
        session.store.edit('Seed unnamed gapped floor',draft=>{
          const points=[{x:0,y:0},{x:120,y:0},{x:120,y:-120},{x:0,y:-120}];
          for(let i=0;i<3;i++)addWallBetween(draft,points[i],points[i+1],{height:96,thickness:4.5});
        });
        return {rooms:session.store.plan.rooms.length};
      },
      unnamedFloor() {
        const {session}=appContext();
        const floor=planSpace.getObjectByName('RoomFloorFinishes');
        const base=session.store.plan;
        return {rooms:base.rooms.length,finish:base.settings.defaultFloorFinish,preview:session.review.previewPlan?.settings.defaultFloorFinish,visible:floor?.visible,vertices:floor?.geometry.getAttribute('position')?.count??0,uvs:floor?.geometry.getAttribute('uv')?.count??0,textured:!!floor?.material.length&&floor.material.every(m=>m.map?.image?.width>=256)};
      },
      phaseTwo() {
        const { session } = appContext();
        const model = planSpace.getObjectByName('FixtureModel:phase-two-chair');
        const ceiling = planSpace.getObjectByName('Ceilings');
        const variants = session.readLayoutVariants();
        const saved = variants.list.find((entry) => entry.name === 'Add a chair and finish the studio');
        return {
          modelParts: model?.children.filter(m=>m.userData.finish !== undefined).length ?? 0,
          // SDK depth materials enable blending for the soft edges, while
          // the opaque model parts must keep full opacity and depth writes.
          solid: model?.children.filter(m=>m.userData.finish !== undefined).every(m=>m.material.depthWrite && m.material.opacity===1) ?? false,
          contactShadow: model?.children.some(m=>m.userData.iwsdkContactShadow || m.name==='ContactShadow') ?? false,
          ceilingVertices: ceiling?.geometry.getAttribute('position')?.count ?? 0,
          active: variants.active,
          activeHasFixture: session.store.plan.fixtures.some((fixture) => fixture.id === 'phase-two-chair'),
          activeHasModel: !!session.store.plan.models['phase-two-oak-chair'],
          savedFixture: saved?.plan?.fixtures.find((fixture) => fixture.id === 'phase-two-chair'),
          savedRoom: saved?.plan?.rooms.find((room) => room.name === 'Studio'),
          pickerRefreshed: [...document.querySelectorAll('#variant-picker option')].some((option) => option.value === saved?.id),
        };
      },
      hidden(){
       const {session}=appContext(),p=session.review.effectivePlan(session.store.plan),region=p.hiddenRegions.find(r=>r.id==='phase-four-area');
       const mask=planSpace.getObjectByName('HiddenRegionMask:phase-four-area'),border=planSpace.getObjectByName('HiddenRegionSafety:phase-four-area'),planes=planSpace.getObjectByName('HiddenPortalPlannedSurfaces');
       return {region,committed:session.store.plan.hiddenRegions.some(r=>r.id==='phase-four-area'),mask:!!mask?.visible,border:!!border?.visible,planes:!!planes?.visible};
      },
      seedCouchMove() {
        const { session } = appContext();
        session.store.edit('Seed real couch', draft => {
          placeFixture(draft, {kind:'real',shape:'box',category:'couch',label:'Reading couch',
            x:60,y:-120,z:0,width:36,depth:24,height:30,attachment:{kind:'floor'}}, 'reading-couch');
        });
        return true;
      },
      couchMove() {
        const { session } = appContext();
        const { store, review } = session;
        const visible = review.effectivePlan(store.plan);
        const moved = p => p.fixtures.find(f => f.relocatedFrom === 'reading-couch') ?? null;
        return {
          source: store.plan.fixtures.find(f => f.id === 'reading-couch'),
          preview: moved(visible), committed: moved(store.plan),
          hidden: visible.hiddenRegions.some(region => region.fixtureId === 'reading-couch'),
          committedHidden: store.plan.hiddenRegions.some(region => region.fixtureId === 'reading-couch'),
          side: review.previewCompareMode, active: !!review.activeProposal,
        };
      },
      seedHiddenFinish(){
        const {session}=appContext();session.store.edit('Seed planned finish',d=>{d.settings.defaultFloorFinish='lvp';});return true;
      },
      seedColorCutout(){
        const {session}=appContext();
        session.store.edit('Seed real cutout for color preview',d=>{
          const id=addWallBetween(d,{x:120,y:40},{x:240,y:40},{kind:'existing',height:96,thickness:6});
          if(!id||!addCutout(d,id,[{u:16,v:12},{u:48,v:12},{u:48,v:44},{u:16,v:44}]))throw Error('Failed to seed real cutout');
        });
        return true;
      },
      wallColors(){
        const {session}=appContext(),plan=session.review.effectivePlan(session.store.plan);
        const wall=plan.walls.find(w=>w.materialId==='phase-polish-navy'),cut=plan.cutouts.find(c=>c.color==='#ff00ff');
        const mesh=wall&&planSpace.getObjectByName('CustomWallMaterial:'+wall.id);
        const real=cut&&planSpace.getObjectByName('PaintedWall:'+cut.wallId);
        const magenta = name => {
          const mesh = planSpace.getObjectByName(name);
          const rgb = mesh?.geometry.getAttribute('color')?.array;
          if (mesh?.visible && rgb) {
            for (let i = 0; i < rgb.length; i += 3) {
              if (rgb[i] > .99 && rgb[i + 1] < .01 && rgb[i + 2] > .99) return true;
            }
          }
          return false;
        };
        return {wallOpaque:!!mesh?.visible&&mesh.material.opacity===1&&mesh.material.depthWrite,realOpaque:!!real?.visible&&real.material.opacity===1,
          cutoutVisible: !!planSpace.getObjectByName('CutoutEdges')?.visible, trimMagenta: magenta('CutoutTrim')};
      },
      materials(){
        const {session}=appContext(),plan=session.review.effectivePlan(session.store.plan),definition=plan.materials['phase-three-oak'];
        const wall=plan.walls.find(w=>w.materialId==='phase-three-oak'),room=plan.rooms.find(r=>r.floorMaterialId==='phase-three-oak');
        const mesh=wall&&planSpace.getObjectByName('CustomWallMaterial:'+wall.id),floor=planSpace.getObjectByName('RoomFloorFinishes');
        const material=floor?.material.find(m=>m.name==='CustomMaterial:phase-three-oak:floor');
        return {defined:!!definition,wall:!!wall,room:!!room,committed:!!session.store.plan.materials['phase-three-oak'],
          wallRendered:!!mesh?.material?.map&&mesh.geometry.getAttribute('uv')?.count===mesh.geometry.getAttribute('position')?.count,
          floorRendered:!!material?.map&&!!material.bumpMap&&!!material.roughnessMap&&floor.visible};
      },
      restore() {
        window.fetch = originalFetch;
        captureService.takePhoto = originalPhoto;captureService.openPhotoPreview=originalPreview;
        if (savedPrefs === null) localStorage.removeItem(prefsKey);
        else localStorage.setItem(prefsKey,savedPrefs);
        if (saved === null) localStorage.removeItem(key);
        else localStorage.setItem(key, saved);
        delete window.plannerAIScenario;
      },
    };
    window.fetch = async (url, options) => {
      if (url === baseUrl + '/audio/speech') {
        // A short silent PCM WAV keeps the real playback path local to the emulator.
        const wav = new ArrayBuffer(44 + 3200);
        const bytes = new DataView(wav);
        bytes.setUint32(0, 0x52494646); // RIFF
        bytes.setUint32(4, wav.byteLength - 8, true);
        bytes.setUint32(8, 0x57415645); // WAVE
        bytes.setUint32(12, 0x666d7420); // fmt
        bytes.setUint32(16, 16, true);
        bytes.setUint16(20, 1, true);
        bytes.setUint16(22, 1, true);
        bytes.setUint32(24, 16000, true);
        bytes.setUint32(28, 32000, true);
        bytes.setUint16(32, 2, true);
        bytes.setUint16(34, 16, true);
        bytes.setUint32(36, 0x64617461); // data
        bytes.setUint32(40, wav.byteLength - 44, true);
        return new Response(wav, { headers: { 'Content-Type': 'audio/wav' } });
      }
      if (url !== baseUrl + '/chat/completions') return originalFetch(url, options);
      const request = JSON.parse(options.body);
      const last=request.messages.at(-1);
      if (last.role==='tool') {
        const result=JSON.parse(last.content);
        if (last.tool_call_id==='couch-move-call') {
          if (result.relocatedFrom!=='reading-couch' || result.x!==115 || result.y!==-120)
            throw Error('Invalid couch move result: '+last.content);
          return Response.json({choices:[{message:{content:JSON.stringify({reply:'Previewing your couch in a new spot.'})}}]});
        }
        if (!result.previewed || last.tool_call_id!=='color-call') throw Error('Invalid swatch tool response');
        calls.at(-1).toolResult=result.previewed;
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Previewing '+result.previewed})}}]});
      }
      const content = last.content;
      const text = typeof content === 'string' ? content : content.find(p=>p.type==='text').text;
      const images = typeof content === 'string' ? [] : content.filter(p=>p.type==='image_url').map(p=>p.image_url.url);
      const [rawContext, prompt] = text.split('\n\nUser request:\n');
      const context = JSON.parse(rawContext.slice(rawContext.indexOf('{')));
      const wall = context.plan.walls.find(({ id }) => id === context.plan.selection?.id);
      const call = {
        prompt,
        spoken: request.messages[0]?.content.includes('Voice mode: The reply will be spoken aloud'),
        images, photos: context.photos, files: context.files,hasCapture:context.plan.hasCapture,
        selected: context.plan.selection?.kind,
        viewer: context.plan.viewer,
        stream: request.stream,
        height: wall?.height,
        marks: context.plan.marks.map((mark) => mark.kind),
        priorSummary: context.activeProposal?.summary,
        adjustedPreview: !!context.adjustedPreviewPlan,
        designBrief:context.plan.designBrief,
        history: request.messages.slice(1, -1),
        jsonMode: request.response_format?.type === 'json_object',
        authenticated: new Headers(options.headers).get('authorization') === 'Bearer mock-scenario-key',
        model: request.model,
        canceled: false,
      };
      calls.push(call);
      if (prompt==='Move this couch to the open spot') {
        if (context.plan.selection?.id!=='reading-couch' || !request.tools?.some(t=>t.function.name==='moveObject'))
          throw Error('The selected real couch did not reach the model.');
        return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[
          {type:'function',id:'couch-move-call',function:{name:'moveObject',
            arguments:JSON.stringify({id:'reading-couch',direction:'position',x:115,y:-120})}}
        ]}}]});
      }
      if (prompt==='Try the other color' || prompt==='Switch back to the one I just had') {
        if (!request.tools?.some(t=>t.function.name==='previewMaterial')) throw Error('Missing planner tools');
        const {target,material}=context.review.swatches.other;
        return Response.json({choices:[{finish_reason:'tool_calls',message:{content:null,tool_calls:[
          {type:'function',id:'color-call',function:{name:'previewMaterial',arguments:JSON.stringify({target,material})}}
        ]}}]});
      }
      const retryStopped = prompt === 'Hold this request until Stop' && calls.some((item) => item.prompt === prompt && item.canceled);
      if (prompt.startsWith('Hold this request') && !retryStopped) {
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
          call.canceled = true;
          reject(options.signal.reason);
        }, { once: true }));
      }
      if(prompt==='Explore paint colors'||prompt.startsWith('Suggest 5 paint colors')){
        const target=wall??context.plan.walls.find(w=>w.kind==='new');
        const surface={id:'wall-colors',title:'Wall colors',anchor:{kind:'element',targetKind:'wall',id:target.id},blocks:[
          {kind:'stats',items:[{label:'Options',value:'3 colors'}]},
          {kind:'swatches',target:{kind:'wall',id:target.id},items:[{label:'Sage',hex:'#718477'},{label:'Navy',hex:'#223366'},{label:'Cream',hex:'#ede2d0'}]},
          {kind:'choices',prompt:'Want a recommendation?',items:[{label:'Just pick for me',action:{kind:'sendPrompt',prompt:'Pick a favorite paint color'}},{label:'Keep exploring',action:{kind:'dismiss'}}]}
        ]};
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Three colors to try.',surface})}}]});
      }
      if(prompt==='Review a layout with sliders'){
        const target=wall??context.plan.walls.find(w=>w.kind==='new');
        const proposal={summary:'Layout options',changes:[
          {kind:'patchWall',id:target.id,patch:{height:94}},
          {kind:'placeFixture',fixture:{id:'surface-table',kind:'new',shape:'box',category:'table',label:'Review table',x:60,y:-80,z:0,width:30,depth:24,height:30,attachment:{kind:'floor'}}},
          {kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:false}}
        ]};
        const surface={id:'layout-review',title:'Review layout',anchor:{kind:'viewer'},blocks:[
          {kind:'checklist',items:[{label:'Wall height',changeIndex:0,checked:true},{label:'New table',changeIndex:1,checked:true},{label:'Floor finish',changeIndex:2,checked:true}]},
          {kind:'slider',label:'Table width',min:24,max:48,step:6,value:30,unit:'in',bind:{kind:'fixture',id:'surface-table',property:'width'}},
          {kind:'slider',label:'Compare',min:0,max:1,step:.25,value:1,unit:'',bind:{kind:'proposal',property:'fade'}}
        ]};
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Review these three operations.',proposal,surface})}}]});
      }
      if(prompt.startsWith('Refine around my edits'))return Response.json({choices:[{message:{content:JSON.stringify({reply:'I will preserve your color and improve the surrounding layout.'})}}]});
      if(prompt==='Pick a favorite paint color')return Response.json({choices:[{message:{content:JSON.stringify({reply:'I would pick sage.',surface:{id:'recommendation',title:'Recommended color',anchor:{kind:'viewer'},blocks:[{kind:'stats',items:[{label:'Pick',value:'Sage'}]}]}})}}]});
      if(prompt==='Read the attached takeoff')return Response.json({choices:[{message:{content:JSON.stringify({reply:'## Material takeoff\n| Item | Quantity |\n| --- | --- |\n| Wall | `96 in` |\n> Check the opening.'})}}]});
      if (prompt === 'Look at this wall') {
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          reply: 'Aim at the wall and pinch to take a photo.', action: 'openCamera',
        }) } }] });
      }
      if(prompt==='Hide the coffee table in this corner'){
       return Response.json({choices:[{message:{content:JSON.stringify({reply:'The coffee table is visually hidden only. It remains physically present.',proposal:{summary:'Hide coffee table',changes:[{kind:'hideRealRegion',region:{id:'phase-four-area',label:'Coffee table',x:60,y:-120,z:0,width:30,depth:24,height:24,mode:'auto'}}]}})}}]});
      }
      if(prompt==='Paint the wall navy and the cutout magenta'){
        const cut=context.plan.cutouts.at(-1),target=wall??context.plan.walls.find(w=>w.kind==='new');
        const changes=[{kind:'defineMaterial',id:'phase-polish-navy',material:{name:'Navy paint',pattern:'drywall',baseColor:'#223366',tileWidthIn:12,tileHeightIn:12}},
          {kind:'setSurfaceMaterial',target:'wall',id:target.id,materialId:'phase-polish-navy'},
          {kind:'patchWall',id:cut.wallId,patch:{paint:'gray'}},{kind:'patchCutout',id:cut.id,patch:{color:'#ff00ff'}}];
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Navy wall and magenta opening.',proposal:{summary:'Recolor wall and cutout',changes}})}}]});
      }
      if(prompt==='Match the oak sample to the wall and room floor'){
        const target=wall??context.plan.walls[0],room=context.plan.rooms[0];
        const changes=[{kind:'defineMaterial',id:'phase-three-oak',material:{name:'Warm White Oak',pattern:'plank',baseColor:'#c8af91',secondaryColor:'#aa8665',groutColor:'#5f4633',tileWidthIn:7,tileHeightIn:48,roughness:.7}},
          {kind:'setSurfaceMaterial',target:'wall',id:target.id,materialId:'phase-three-oak'},
          room?{kind:'setSurfaceMaterial',target:'room-floor',id:room.id,materialId:'phase-three-oak'}:{kind:'setSurfaceMaterial',target:'default-floor',materialId:'phase-three-oak'}];
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Warm White Oak is ready to preview.',proposal:{summary:'Match the oak finish',changes}})}}]});
      }
      if(prompt==='Stream a thought'){
        const encoder=new TextEncoder();
        const chunk=delta=>encoder.encode('data: '+JSON.stringify({choices:[{index:0,delta}]})+'\n\n');
        let timer;
        return new Response(new ReadableStream({
          start(controller){
            controller.enqueue(chunk({reasoning:'Checking doorway clearance against the wall...'}));
            // Keep the first step active until the emulator has actually inspected
            // it. A fixed 6.5s race is unreliable on software-rendered CI.
            const finish=()=>{clearTimeout(timer);delete window.plannerAIScenario.finishReasoning;controller.enqueue(chunk({reasoning:'\n\n**Reviewing the dimensions**\nThe available width and depth match the wall.'}));controller.enqueue(chunk({content:JSON.stringify({reply:'The clearance looks good in the recorded plan.',focus:context.plan.walls.length?[{kind:'wall',id:(wall??context.plan.walls[0]).id,label:'Clearance here'}]:[]})}));controller.enqueue(encoder.encode('data: [DONE]\n\n'));controller.close();};
            window.plannerAIScenario.finishReasoning=finish;
            timer=setTimeout(finish,90000);
          },
          cancel(){clearTimeout(timer);delete window.plannerAIScenario.finishReasoning;}
        }),{headers:{'content-type':'text/event-stream'}});
      }
      if (prompt === 'Stack two crates here') {
        const [x,y] = context.plan.viewer.inFrontPoint;
        const crate = (id) => ({kind:'placeFixture',fixture:{id,category:'crate',label:id==='crate-a'?'Crate A':'Crate B',kind:'new',shape:'box',x,y,z:0,width:20,depth:20,height:20,attachment:{kind:'floor'}}});
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Two crates, one on the other.',proposal:{summary:'Two crates',changes:[crate('crate-a'),crate('crate-b')]}})}}]});
      }
      if (prompt === 'Put a table in front of me') {
        const [x,y] = context.plan.viewer.inFrontPoint;
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Here is a table in front of you.',proposal:{summary:'Place table nearby',changes:[{
          kind:'placeFixture',fixture:{id:'nearby-table',category:'table',kind:'new',shape:'box',x,y,z:0,width:30,depth:24,height:30,
            yaw:context.plan.viewer.facingViewerYaw,attachment:{kind:'floor'}}
        }]}})}}]});
      }
      if(prompt==='Describe attached photo' && calls.filter(c=>c.prompt===prompt).length<=2)
        return Response.json({error:{message:'Temporary provider failure'}},{status:503});
      if(prompt==='Make it realistic'){
        const code='const b=(w,d,h,p,part,color)=>add(roundedBox(w,d,h,.3),{pos:p,part,color,finish:"matte"});b(72,36,1.5,[0,0,35.25],"top","#eeeeee");b(68,24,30,[0,3,19],"body","#445544");for(let i=0;i<4;i++)b(16,.8,28,[-25.5+i*17,-9.4,19],"fronts","#445544");b(66,20,4,[0,3,2],undefined,"#222222");';
        return Response.json({choices:[{message:{content:JSON.stringify({reply:'Here is a detailed island, same size and place.',proposal:{summary:'Make the island realistic',changes:[
          {kind:'defineModel',id:'isle-real',model:{kind:'script',bounds:[72,36,36],code,parts:{top:'matte',body:'matte',fronts:'matte'}}},
          {kind:'patchFixture',id:'isle',patch:{assetId:'isle-real'}}]}})}}]});
      }
      if(prompt==='Describe attached photo')return Response.json({choices:[{message:{content:JSON.stringify({reply:'I received your photo.'})}}]});
      if(prompt==='Finish whole floor')return Response.json({choices:[{message:{content:JSON.stringify({reply:'I suggest vinyl plank throughout.',proposal:{summary:'Finish whole floor',changes:[{kind:'patchSettings',patch:{defaultFloorFinish:'lvp',applyToRooms:true}}]}})}}]});
      if (retryStopped) return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'Ready to continue.' }) } }] });
      if (prompt === 'Add a chair and finish the studio') {
        const room = context.plan.rooms[0];
        const changes = [
          { kind: 'defineModel', id: 'phase-two-oak-chair', model: {
            kind: 'script', bounds: [20,20,34],
            code: `add(roundedBox(20,20,2,.5),{color:'#885a35',finish:'wood',pos:[0,0,18]}); for(const x of [-8,8]) for(const y of [-8,8]) add(new THREE.BoxGeometry(2,2,17),{color:'#885a35',finish:'wood',pos:[x,y,8.5]}); add(roundedBox(20,2,15,.5),{color:'#885a35',finish:'wood',pos:[0,9,26.5]});`,

          } },
          { kind: 'placeFixture', fixture: { id: 'phase-two-chair', assetId: 'phase-two-oak-chair', category: 'chair',
            kind: 'new', shape: 'box', x: 25, y: -75, z: 0, width: 20, depth: 20, height: 34, attachment: { kind: 'floor' } } },
          { kind: 'upsertRoom', id: room.id, seed: { x: room.seed[0], y: room.seed[1] }, name: 'Studio', ref: 'studio' },
          { kind:'patchRoom',id:'studio',patch:{ceilingType: 'drop', ceilingHeight: 90}},
        ];
        const content = JSON.stringify({ reply: 'The preview adds an oak chair and a drop ceiling.', proposal: { summary: prompt, changes } });
        return Response.json({ choices: [{ message: { content } }] });
      }
      if (prompt === 'Material takeoff') return Response.json({ choices: [{ message: { content: JSON.stringify({ reply: 'The plan has no material quantities yet.' }) } }] });
      if (prompt === 'Summarize that in a few points.') {
        const content = JSON.stringify({ reply: ['# Wall summary', '', ...Array.from({ length: 5 }, (_, i) =>
          `- Point ${i + 1}: The wall stays in this layout.`), '', 'End of the summary.'].join('\n') });
        return Response.json({ choices: [{ message: { content } }] });
      }
      const height = prompt === 'Make this wall 106 inches' ? 106 : prompt === 'Make it 110 inches instead' ? 110 : undefined;
      const result = height
        ? { reply: `I suggest ${height} inches.`, proposal: { summary: `Set wall to ${height} inches`, changes: [{ kind: 'patchWall', id: wall.id, patch: { height } }] } }
        : { reply: [
          `# The wall is ${wall.height} inches tall.`, '',
          ...Array.from({ length: 18 }, (_, i) => `- **Detail ${i + 1}** about the wall and its surrounding space.`),
          '', 'End of the layout notes.',
        ].join('\n') };
      return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
    };
    return { installed: true };
  }, { action, prompt });
}
