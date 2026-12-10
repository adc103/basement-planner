import assert from 'node:assert/strict';
export default async function checkWorkspaceInput({page,frame}){
  const runtime=frame??page;
  const snapshot=()=>runtime.evaluate(async()=>{
    const {keyboardSnapshot}=await import('/src/ui/workspace-keyboard.ts');
    return {...keyboardSnapshot(),domEditor:!!document.querySelector('[aria-label="Design request"]')};
  });
  const expected='Try a taller wall with storage and add two outlets beside the workbench.';
  const before=await snapshot();
  assert.equal(before.visible,true);assert.equal(before.domEditor,false);
  await runtime.locator('body').evaluate(body=>{body.tabIndex=-1;body.focus();});
  if(process.env.BP_WORKSPACE_INPUT_ACTION==='reopen'){
    assert.equal(before.text,expected);
    await page.keyboard.press('Backspace');await page.keyboard.type('.');
  }else{
    await page.keyboard.type(expected);
  }
  assert.equal((await snapshot()).text,expected);
  return {typed:expected};
}
