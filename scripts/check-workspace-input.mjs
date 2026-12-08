import assert from 'node:assert/strict';

export default async function checkWorkspaceInput({ page, frame }) {
  const runtime = frame ?? page;
  const input = runtime.getByRole('textbox', { name: 'Design request' });
  // UIKit's backing input is off-screen. A ray click should already have focused it.
  assert.equal(await input.evaluate((element) => element.ownerDocument.activeElement === element), true);
  await page.keyboard.type('Try a taller wall');
  assert.equal(await input.inputValue(), 'Try a taller wall');
  return { editable: true };
}
