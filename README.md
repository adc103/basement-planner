# Basement Planner

Lay out new walls and doors in your real basement with a Meta Quest 3 or 3S.
It runs in the Quest Browser (WebXR) on Meta's
[Immersive Web SDK](https://iwsdk.dev). No PC is needed to use it.

This is the lean rebuild. The original app is kept on the `archive/v0` branch. The
build plan and milestones are in the project's rebuild plan doc.

## Using it

Open the site in the Quest Browser and select **Enter AR**. Your plan saves
automatically on the headset. On the flat page, **Export plan** downloads a
backup file and **Import plan** restores one.

Add `?dev` to the URL to show a performance readout (fps, frame time, draw
calls, triangles) on the page and in the welcome panel.

## Development

```sh
npm install
npm run dev          # IWSDK dev server + IWER emulator (https://localhost:8081)
npm test             # unit tests for src/core and the plan session
npm run typecheck
npm run smoke        # headless emulator: boots the app and enters an AR session
npm run build        # static site in dist/
```

IWER is IWSDK's in-browser XR emulator, so most work can be tested without a
headset. To try it on a Quest, run `npm run dev` and open the network URL it
prints in the Quest Browser on the same Wi-Fi, then accept the local
certificate warning.

`iwsdk.config.json` is the project authority (scene, assets, XR features).
See `AGENTS.md` for the IWSDK conventions this project follows.

### Layout

```
src/core/        plan model and pure logic (no three.js), unit tested
  plan.ts          zod schema; everything stored in inches
  ops.ts           add, split and delete walls and openings
  store.ts         undo/redo via Immer patches
  wallGeometry.ts  mitered wall footprints (L, T, X joins)
  snapping.ts      snapping engine
  alignment.ts     two-point plan <-> room transform
  roomScan.ts      Quest Space Setup -> walls
src/app/         plan session: load, autosave, export/import
src/*.ts         IWSDK entry point, systems and components
public/ui/       UIKitML panels
public/scenes/   scene composition
tests/           Vitest unit tests
scripts/         emulator smoke test
```

CI runs typecheck, tests, build and the smoke test on every push to `lean`.
The site deploys to GitHub Pages; `lean` is published under `/next/`.

## License

MIT
