// Run by freshApp before each reload. XR features the next session leaves out, for this browser (see xrOffFeatures in
// src/app/no-boundary.ts). Set by freshApp from BP_XROFF: scenarios run without
// IWER's emulated depth sensing unless they test it, because computing it
// stalls the page for most of every frame under software rendering.
export default async function emulatorFeatures({ page, frame }) {
  const off = process.env.BP_XROFF ?? '';
  return (frame ?? page).evaluate((value) => {
    // A fresh app starts with no saved layouts and no AI connection: the local browser keeps them between
    // runs (CI does not), and an old 'Headset test layout', the 20-layout limit or a test AI provider left by
    // an interrupted run changed what the dock scenario tested.
    for (const key of ['bp:plan-variants:v1', 'bp:ai-config:v1', 'bp:ai-workspace']) localStorage.removeItem(key);
    // The first-steps card sits in the room and would be in the way of the other scenarios.
    localStorage.setItem('bp:first-steps', 'done');
    if (value) localStorage.setItem('bp:xroff', value);
    else localStorage.removeItem('bp:xroff');
    return localStorage.getItem('bp:xroff') ?? '';
  }, off);
}
