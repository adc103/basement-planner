import assert from 'node:assert/strict';

export default async function checkWorkspaceInput({ page, frame }) {
  const runtime = frame ?? page;
  const input = runtime.getByRole('textbox', { name: 'Design request' });
  // The native editor stays rendered inside the viewport so Quest can send text to it.
  assert.equal(await input.evaluate((element) => element.ownerDocument.activeElement === element), true, 'the native field should receive focus from the headset press');
  assert.equal(await input.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.left >= 0 && bounds.top >= 0 && bounds.left < element.ownerDocument.documentElement.clientWidth &&
      Number(element.ownerDocument.defaultView.getComputedStyle(element).opacity) > 0;
  }), true, 'the native field should stay within the viewport');
  await page.keyboard.type('Try a taller wall');
  assert.equal(await input.inputValue(), 'Try a taller wall');
  // Simulate a native keyboard value arriving without a desktop key event.
  await input.evaluate((element) => { element.value += ' with storage and add two outlets beside the workbench.'; });
  return { editable: true };
}
