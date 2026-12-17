// Run by freshApp before each reload. XR features the next session leaves out, for this browser (see xrOffFeatures in
// src/app/no-boundary.ts). Set by freshApp from BP_XROFF: scenarios run without
// IWER's emulated depth sensing unless they test it, because computing it
// stalls the page for most of every frame under software rendering.
export default async function emulatorFeatures({ page, frame }) {
  const off = process.env.BP_XROFF ?? '';
  return (frame ?? page).evaluate((value) => {
    // A fresh app starts with no saved layouts: the local browser keeps them between runs (CI does not),
    // and an old 'Headset test layout' or the 20-layout limit changed what the dock scenario tested.
    localStorage.removeItem('bp:plan-variants:v1');
    if (value) localStorage.setItem('bp:xroff', value);
    else localStorage.removeItem('bp:xroff');
    return localStorage.getItem('bp:xroff') ?? '';
  }, off);
}
