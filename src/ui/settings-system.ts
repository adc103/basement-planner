import { createSystem, DepthSensingSystem, type UIKit, type UIKitMLAsset, type Entity } from '@iwsdk/core';
import { AppState, Tool } from '../app-state-component.js';
import { loadAIConfig, saveAIConfig, MODEL_PRESETS, isLiveAI } from '../ai/config.js';
import { VoicePlayback } from '../ai/voice.js';
import { workspacePreferences, saveWorkspacePreferences } from '../app/workspace-preferences.js';
import { feedback } from '../input/feedback.js';
import { editTarget } from '../app/edit-target.js';
import { FINISHES } from '../core/plan.js';
import { saveShowPrefs } from '../app/show-layers.js';
import { setPanelActive } from './panel-active.js';
import { placePanelInFront } from './spatial-panel.js';

const PLACEMENT={distance:.72,elevation:.01};
const DEPTH_KEY='bp:depth-occlusion';
export class SettingsSystem extends createSystem({app:{required:[AppState]}}){
  private panel?:Entity;
  private doc?:UIKitMLAsset;
  private shown=false;
  private playback=new VoicePlayback();
  private demoSpeech?:SpeechSynthesisUtterance;
  private depth?:DepthSensingSystem;
  init():void{
    this.panel=this.world.getSceneEntity('settings');
    this.doc=this.world.getSceneObject<UIKitMLAsset>('settings');
    this.depth=this.world.getSystem(DepthSensingSystem);
    try{if(this.depth&&localStorage.getItem(DEPTH_KEY)!==null)this.depth.config.enableOcclusion.value=localStorage.getItem(DEPTH_KEY)!=='false';}catch{}
    setPanelActive(this.panel,false);
    const on=(id:string,fn:(app:Entity)=>void)=>{
      const el=this.doc?.getElementById(id);if(!el)return;el.name=id;
      const click=()=>{feedback.unlock();const app=this.queries.app.entities.values().next().value;if(app){fn(app);this.refresh();}};
      el.addEventListener('click',click);this.cleanupFuncs.push(()=>el.removeEventListener('click',click));
    };
    on('settings-done',app=>app.setValue(AppState,'settingsOpen',false));
    on('settings-model',()=>{
      const config=loadAIConfig(),presets=MODEL_PRESETS[config.provider];
      if(!presets.length)return this.say('Choose a live provider in Companion > AI Setup first.');
      const index=presets.findIndex(p=>p.id===config.model);
      try{saveAIConfig({...config,model:presets[(index+1)%presets.length]!.id});this.say('Model saved.');}catch{this.say('Could not save model.');}
    });
    on('settings-voice',()=>{const value=!workspacePreferences().voiceReplies;saveWorkspacePreferences({voiceReplies:value});if(!value)this.stopVoice();});
    on('settings-camera',()=>saveWorkspacePreferences({camera:!workspacePreferences().camera}));
    on('settings-test-voice',()=>{
      const config=loadAIConfig();
      if(!isLiveAI(config)){
        if(typeof SpeechSynthesisUtterance==='undefined'||!globalThis.speechSynthesis){this.say('Connect a live AI provider in Companion > AI Setup to test voice.');return;}
        this.stopVoice();
        const speech=new SpeechSynthesisUtterance('Hello. Your basement planner voice is ready.');
        this.demoSpeech=speech;
        speech.onend=()=>{if(this.demoSpeech===speech){this.demoSpeech=undefined;this.say('Device voice test complete.');}};
        speech.onerror=()=>{if(this.demoSpeech===speech){this.demoSpeech=undefined;this.say('Device voice unavailable. Connect a live AI provider.');}};
        speechSynthesis.speak(speech);this.say('Testing device voice...');return;
      }
      this.playback.unlock();this.say('Testing voice...');
      void this.playback.play(config,'Hello. Your basement planner voice is ready.').then(()=>{if(this.shown)this.say('Voice test sent.');}).catch(()=>{if(this.shown)this.say('Voice test failed. Check the speech model in AI Setup.');});
    });
    on('settings-sounds',()=>{feedback.setSoundEffects(!feedback.soundEffects);if(feedback.soundEffects)feedback.unlock();});
    on('settings-haptics',()=>{feedback.setHaptics(!feedback.haptics);if(feedback.haptics)feedback.emit('commit');});
    on('settings-depth',()=>{
      if(!this.depth)return this.say('Depth occlusion is unavailable on this headset.');
      const enabled=!this.depth.config.enableOcclusion.peek();
      this.depth.config.enableOcclusion.value=enabled;
      try{localStorage.setItem(DEPTH_KEY,String(enabled));}catch{}
    });
    for(const finish of FINISHES)on('settings-floor-'+finish,app=>{
      editTarget().edit('Whole-floor finish',d=>{d.settings.defaultFloorFinish=finish;for(const room of d.rooms)room.finish=finish;});
      app.setValue(AppState,'showFloorFinishes',finish!=='none');saveShowPrefs(app);
      feedback.emit('commit');this.say('Floor finish saved. Undo restores the previous finish.');
    });
    this.cleanupFuncs.push(()=>{this.stopVoice();setPanelActive(this.panel,false);});
  }
  update():void{
    const app=this.queries.app.entities.values().next().value;if(!app)return;
    const show=!!app.getValue(AppState,'settingsOpen')&&this.world.renderer.xr.getSession()!==null;
    if(show===this.shown)return;
    this.shown=show;setPanelActive(this.panel,show);
    if(show){if(this.panel?.object3D)placePanelInFront(this.panel.object3D,this.player.head,PLACEMENT);this.refresh();}
    else{app.setValue(AppState,'settingsOpen',false);this.stopVoice();}
  }
  private stopVoice():void{this.playback.stop();if(this.demoSpeech){this.demoSpeech.onend=this.demoSpeech.onerror=null;this.demoSpeech=undefined;globalThis.speechSynthesis?.cancel();}}
  private say(text:string):void{this.doc?.getElementById<UIKit.Text>('settings-status')?.setProperties({text});}
  private refresh():void{
    const config=loadAIConfig(),prefs=workspacePreferences();
    this.doc?.getElementById<UIKit.Text>('settings-model-label')?.setProperties({text:'Model: '+(config.provider==='demo'?'Local demo':MODEL_PRESETS[config.provider].find(p=>p.id===config.model)?.label??config.model)});
    const toggle=(id:string,label:string,value:boolean)=>{
      this.doc?.getElementById('settings-'+id)?.setProperties({variant:value?'primary':'secondary'});
      this.doc?.getElementById<UIKit.Text>('settings-'+id+'-label')?.setProperties({text:label+(value?' on':' off')});
    };
    toggle('voice','Voice replies',prefs.voiceReplies);toggle('camera','Camera',prefs.camera);
    toggle('sounds','Sounds',feedback.soundEffects);toggle('haptics','Haptics',feedback.haptics);
    toggle('depth','Depth occlusion',this.depth?.config.enableOcclusion.peek()??false);
    const finish=editTarget().plan.settings.defaultFloorFinish;
    for(const value of FINISHES)this.doc?.getElementById('settings-floor-'+value)?.setProperties({variant:value===finish?'primary':'secondary'});
  }
}
