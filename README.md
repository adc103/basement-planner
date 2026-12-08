# Basement Planner

Lay out new walls and doors in your real basement with a Meta Quest 3 or 3S.
It runs in the Quest Browser (WebXR) on Meta's
[Immersive Web SDK](https://iwsdk.dev). No PC is needed to use it.

The original app is kept on the `archive/v0` branch. The current plan format is v3. Recognized v1 and v2 plans are migrated on load or import. Older photo captures may need to be imported again.

## Using it

Open the site in the Quest Browser and select **Enter AR**. The menu floats
above your left hand or controller; point and pinch (or pull the trigger)
with your right.

| Tool | What it does |
| --- | --- |
| **Walls** | Pinch corners on the floor. Snaps to corners, 90 degree guides and whole inches; shows a live length. Pinch the same spot twice, close the loop, press B or Finish to stop. |
| **Doors** | Point at a wall and pinch to add a door. The size button cycles 30, 32, 36 in doors and a 36 in opening. |
| **Inspect** | With no placement tool active, pinch a wall or door for its panel (exact length on a keypad, height, 2x4 or 2x6, real or planned; door width, flip, type). Hold and move to drag a corner, wall or door. |
| **Delete** | Pinch a wall or door to remove it. |
| **Real wall** | Pinch a real wall near each end to add it to the plan as a real wall. |
| **Real door** | Pinch the wall just left and right of a real doorway to add it. |
| **Measure** | Pinch two points; the distance is saved in the plan. |
| **Rooms** | Pinch the floor inside an area closed in by walls to name it; set its name and floor in the panel. |
| **Pins** | Mark outlets, switches, the panel, lights, water heater, furnace, drains, pipes and posts. Press Pins again for the next type; pinch a pin to remove it. Wall outlets, switches and panels snap to standard heights. |
| **Import room** | Bring in your Space Setup walls (automatic refresh is opt-in). |
| **Align** | Pinch two real corners: the first time records them, later it snaps the plan back to them. |

Undo, Redo and Ghost/Solid are in the menu. On the flat page, **2D Plan & Takeoff** shows a dimensioned floor plan with a room list, flooring totals, and material estimates,
ready to print, save as PDF or download as SVG. Your plan saves automatically on
the headset and stays anchored to your room between visits. On the flat page,
**Export plan** downloads a backup file and **Import plan** restores one.

Add `?dev` to the URL to show a performance readout (fps, frame time, draw
calls, triangles).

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

CI runs typecheck, tests, build, the smoke test and the emulator scenarios on
every push to `main`. When they pass, that commit deploys to GitHub Pages as
the site.

## License

MIT
