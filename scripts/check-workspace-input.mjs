import assert from 'node:assert/strict';
export default async function checkWorkspaceInput({page,frame}){
  const runtime=frame??page;
  const reopen=process.env.BP_WORKSPACE_INPUT_ACTION==='reopen';
  const expected='Try a taller wall with storage and add two outlets beside the workbench.';
  // The emulated immersive compositor owns browser focus. Send actual
  // KeyboardEvents to the app window, the same listener hardware keys use,
  // without focusing a DOM element or trying to drive the overlay canvas.
  const result=await runtime.evaluate(async({reopen,expected})=>{
    const {keyboardSnapshot}=await import('/src/ui/workspace-keyboard.ts');
    const before=keyboardSnapshot();
    const key=value=>window.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
    if(reopen){key('Backspace');key('.');}
    else for(const char of expected)key(char);
    return {before,after:keyboardSnapshot(),domEditor:!!document.querySelector('[aria-label="Design request"]')};
  },{reopen,expected});
  assert.equal(result.before.visible,true);assert.equal(result.domEditor,false);
  if(reopen)assert.equal(result.before.text,expected);
  assert.equal(result.after.text,expected);
  return {typed:expected};
}
