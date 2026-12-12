import { DRAFT_LIMIT, workspacePreferences } from '../app/workspace-preferences.js';
import { Quaternion, Vector3, type Entity, type Object3D, type UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { setPanelActive } from './panel-active.js';
import { feedback } from '../input/feedback.js';
import { bindTypingKey } from './typing-key.js';
import { headsetText } from './chat-format.js';

const LIMIT=DRAFT_LIMIT;
const CHARACTERS='1234567890qwertyuiopasdfghjklzxcvbnm';
const SHIFT_NUM='!@#$%^&*()';
const PUNCT={comma:',',period:'.',question:'?',apostrophe:"'",hyphen:'-'};

/** Shared editor state for physical and 3D keys. Cursor is a UTF-16 offset;
 * moving/deleting handles surrogate pairs without tearing a character. */
export class DraftEditor {
  text=''; cursor=0; shifted=false; active=false; enabled=true;
  constructor(private readonly change:(value:string)=>void){}
  write(text:string):void{if(this.text===text)return;this.text=text.slice(0,LIMIT);this.cursor=this.text.length;}
  private replace(text:string,cursor:number):void{this.text=text;this.cursor=cursor;this.change(text);}
  insert(text:string):void{
    if(!this.active||!this.enabled)return;
    const value=text.slice(0,LIMIT-this.text.length);
    if(value)this.replace(this.text.slice(0,this.cursor)+value+this.text.slice(this.cursor),this.cursor+value.length);
  }
  key(key:string):boolean{
    if(!this.active||!this.enabled)return false;
    switch(key){
      case 'Shift':this.shifted=!this.shifted;return true;
      case 'ArrowLeft':if(this.cursor>0)this.cursor-=Array.from(this.text.slice(0,this.cursor)).at(-1)!.length;return true;
      case 'ArrowRight':if(this.cursor<this.text.length)this.cursor+=Array.from(this.text.slice(this.cursor))[0]!.length;return true;
      case 'Home':this.cursor=0;return true;
      case 'End':this.cursor=this.text.length;return true;
      case 'Backspace':if(this.cursor>0){const n=Array.from(this.text.slice(0,this.cursor)).at(-1)!.length;this.replace(this.text.slice(0,this.cursor-n)+this.text.slice(this.cursor),this.cursor-n);}return true;
      case 'Delete':if(this.cursor<this.text.length){const n=Array.from(this.text.slice(this.cursor))[0]!.length;this.replace(this.text.slice(0,this.cursor)+this.text.slice(this.cursor+n),this.cursor);}return true;
      case 'Clear':this.replace('',0);return true;
      default:if(Array.from(key).length===1){this.insert(key);return true;}return false;
    }
  }
  virtual(c:string):void{
    const digit=CHARACTERS.indexOf(c);
    const text=this.shifted?(digit>=0&&digit<10?SHIFT_NUM[digit]!:c.toUpperCase()):c;
    this.key(text);this.shifted=false;
  }
  physical(event:Pick<KeyboardEvent,'key'|'ctrlKey'|'metaKey'|'altKey'|'target'>):boolean{
    if(event.ctrlKey||event.metaKey||event.altKey)return false;
    const target=event.target as HTMLElement|null;
    if(target?.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName??''))return false;
    if(event.key==='Shift')return false;
    return this.key(event.key);
  }
}

/** Only one manifest-backed keyboard. No DOM editing target, no OS IME. */
let activeKeyboard:WorkspaceKeyboard|undefined;
export function keyboardSnapshot(){return {text:activeKeyboard?.editor.text??'',visible:activeKeyboard?.isVisible??false};}
export class WorkspaceKeyboard {
  readonly editor:DraftEditor;
  private readonly cleanup:(()=>void)[]=[];
  private readonly offset=new Vector3();
  private readonly rotation=new Quaternion();
  private visible=false;
  constructor(private readonly panel:Entity|undefined,private readonly doc:UIKitMLAsset|undefined,
    private readonly workspace:Object3D|undefined,change:(value:string)=>void,private readonly send:()=>void,private readonly win:Window=window){
    activeKeyboard=this;
    this.editor=new DraftEditor(change);
    setPanelActive(panel,false);
    const enabled=()=>this.visible&&this.editor.active&&this.editor.enabled;
    const on=(id:string,fn:()=>void,commit=false)=>{
      const el=doc?.getElementById(id);if(!el)return;el.name=id;
      const action=()=>{fn();this.paint();};
      if(!commit){this.cleanup.push(bindTypingKey(el,enabled,action));return;}
      const handler=()=>{if(!enabled())return;feedback.unlock();feedback.emit('detent');action();};
      el.addEventListener('click',handler);this.cleanup.push(()=>el.removeEventListener('click',handler));
    };
    for(const c of CHARACTERS)on('key-'+c,()=>this.editor.virtual(c));
    for(const [key,c] of Object.entries(PUNCT))on('key-'+key,()=>this.editor.virtual(c));
    for(const [id,key] of [['shift','Shift'],['space',' '],['left','ArrowLeft'],['right','ArrowRight'],['backspace','Backspace']])on('key-'+id,()=>this.editor.key(key));
    on('key-clear',()=>this.editor.key('Clear'),true);
    on('key-done',()=>this.blur(),true);on('key-send',()=>{this.blur();this.send();},true);
    win.addEventListener('keydown',this.keydown);
    this.cleanup.push(()=>win.removeEventListener('keydown',this.keydown));
  }
  get isVisible():boolean{return this.visible;}
  open(text:string):void{this.editor.active=true;this.editor.write(text);this.paint();}
  write(text:string):void{this.editor.write(text);this.paint();}
  focus(text:string):void{
    if(!this.editor.active||!this.editor.enabled)return;
    this.editor.write(text);this.editor.cursor=this.editor.text.length;
    const obj=this.panel?.object3D,source=this.workspace;
    if(obj&&source){
      source.getWorldQuaternion(this.rotation);
      source.getWorldPosition(obj.position);
      obj.position.add(this.offset.set(0,workspacePreferences().compact?-.43:-.49,.25).applyQuaternion(this.rotation));
      obj.parent?.worldToLocal(obj.position);
      obj.quaternion.copy(this.rotation);obj.rotateX(-.35);
    }
    this.visible=true;setPanelActive(this.panel,true);this.paint();
  }
  blur():void{this.visible=false;setPanelActive(this.panel,false);this.editor.shifted=false;}
  close():void{this.blur();this.editor.active=false;}
  setEnabled(enabled:boolean):void{this.editor.enabled=enabled;if(!enabled)this.blur();}
  dispose():void{if(activeKeyboard===this)activeKeyboard=undefined;this.close();for(const fn of this.cleanup)fn();this.cleanup.length=0;}
  private keydown=(event:KeyboardEvent):void=>{
    if(!this.editor.active||!this.editor.enabled)return;
    if(event.key==='Escape'&&this.visible){this.blur();event.preventDefault();return;}
    if(event.key==='Enter'&&!event.shiftKey&&this.visible){this.blur();this.send();event.preventDefault();return;}
    if(this.editor.physical(event)){event.preventDefault();this.paint();}
  };
  private paintedShift?:boolean;
  private paint():void{
    if(!this.visible)return;
    const e=this.editor;
    this.doc?.getElementById<UIKit.Text>('keyboard-preview')?.setProperties({text:headsetText(e.text.slice(Math.max(0,e.cursor-60),e.cursor)+'|'+e.text.slice(e.cursor,e.cursor+40))});
    if(e.shifted===this.paintedShift)return;this.paintedShift=e.shifted;
    this.doc?.getElementById('key-shift')?.setProperties({variant:e.shifted?'primary':'secondary'});
    for(const c of CHARACTERS){const i=CHARACTERS.indexOf(c);this.doc?.getElementById<UIKit.Text>('key-'+c+'-label')?.setProperties({text:e.shifted?(i<10?SHIFT_NUM[i]!:c.toUpperCase()):c});}
  }
}
