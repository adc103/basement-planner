# Basement Planner

Plan any room in your home, finished or not, in the room itself with a Meta Quest 3 or 3S. Draw new
walls, doors, ceilings and fixtures over passthrough, see through real walls you
plan to cut, and ask an assistant for layout and finish ideas. It runs in the
Quest Browser (WebXR) on Meta's [Immersive Web SDK](https://iwsdk.dev). **No PC
is needed to use it**: everything runs on the headset, plus the cloud model you
choose to connect.

The site is `main`, deployed to GitHub Pages at the root URL. The original app
lives on the `archive/v0` branch.

## Wall line test

`walls.html` (https://adc103.github.io/basement-planner/walls.html) is a test on its own page: aim at a wall and a dashed line shows where
the headset's depth says it is, pull the trigger, look to both ends, and the wall locks. It cannot change a plan. It saves a
recording (distances only, no photos) so the code in `src/lab/` can be worked on without the headset.

## Using it

Open the site in the Quest Browser and select **Enter mixed reality**.
Check the room outlines and choose **Use this room**, or choose **Draw walls manually**
to start a planned wall without importing a room. With no room saved, **Trace my walls**
pinches the room in, one pinch a wall. If Quest offers **Scan room**,
you can also capture the room first.

### The wrist dock

Raise your left wrist to open the dock; point and pinch (or pull the trigger)
with your right hand. Tap **Edit** to change things and **Done** to just walk around. The top row
always has **Edit**, **Ask AI**, **Undo**, **Redo** and **Settings** (the gear). Below it are four groups:

| Group | What's in it |
| --- | --- |
| **Add** | **Wall** (pinch corners; snaps to corners, 90° guides and whole inches; **Done** returns to editing, **New run** starts a separate wall after the first segment), **Door** (30, 32 or 36 in door, or a 36 in opening); both switch between **Planned** and **Real** to trace what Quest's room scan missed, **Room** (aim to see the enclosed area, pinch to name it, then point at a floor sample to preview it and tap to apply), **Floor** (one finish in every room that is not locked), **Object** (Electrical, Utilities, Structure and Furniture), **Hide something real**. |
| **Measure** | **Distance** between two points, or **Object size** for one thing. |
| **View** | Planned walls see-through, waist-high or solid; **Design vs real**; **Saved layouts**; and what to show or hide: the photo scan, pictures, objects, real walls, planned walls, hidden objects, floor finishes, ceilings, measurements and room names. |
| **Setup** | **Import Quest room** (Space Setup, Quest's own room scan, becomes real walls and doors), **Line up plan** (match the plan to Quest's walls), **Save corners** (mark two recognizable floor corners at least 3 ft apart), **Use saved corners** (mark the same pair in order to recover placement), **Ceiling height** (point up at a joist), **Line up photo scan** and **Reset corners** (while lining up), **Start over**. |

On existing walls, a small field of dots spreads from your pointer when
measuring or aiming a door, pin or wall-mounted object. Dots stay on the
wall as you move. They pause under frame pressure. For a headset comparison
use `?wallfx=off` to disable the effect, then repeat the same movement with
the normal URL. Compare the frame and GPU times in **Copy debug report**.

After a successful Space Setup import, a brief triangular pattern rises over
the detected wall faces. This illustrates the saved scan. It skips very
large rooms and stops if frames run late. Planned furniture casts a lighter,
wider contact shadow as it lifts off the floor, fading out at ten inches.
Use `?roomfx=off` for the old shadows and no import reveal.

### Comparing designs in the room

Choose **View → Design vs real** to see your current design with solid walls,
furniture, flooring and ceilings. Pinch in the room or press the right trigger
to alternate between your design and the real room. You can also use the
switch on your wrist. **Done** restores your editing view and layer choices.
No saved copy or AI proposal is needed.

Choose **View → Saved layouts** to browse saved copies, or **See it in the room** on an AI
proposal. Lower your wrist and point into the room. Pinch with your right
hand or press the right trigger once to switch between the two views.
Press again to switch back. A brief label tells you which view is showing.

**Done** returns to your current layout with undo intact. **Open layout**
switches to the saved design and resets undo. To make a checkpoint, choose
**Save copy** while viewing your current layout. In an AI walkthrough,
**Adjust it** lets you drag the proposal, and **Just look** goes back.

### Choosing objects

Open **Add → Object** for picture buttons in eight tabs: **Living**, **Bedroom**,
**Bath**, **Kitchen**, **Utility**, **Electrical**, **Structure** and **Yours**. Yours
holds everything Ask AI has made for this plan, and keeps it after you delete the
item. Point at a picture for its starting size or mounting height (width, depth
and height in inches for floor items). Tap to start placement. **Back** returns to
the other things to add. The picker remembers
your tab, and **Add** shows the last two distinct choices in **Recent**
for the current session. A recent choice starts placement with the preset’s
original dimensions. It does not copy edits from an existing object.

When placing or moving floor furniture, mint lines show matching centers
or edges. Aim between two pieces or extend a row to match the clear gaps.
Small ticks mark the measured gaps. Pull a few inches away to release the
alignment. A wall snap takes priority so furniture can slide along the wall.

Wall frames and electrical panels show a full-size outline before placement.
Guides match items on the same wall face. Orange warns of an overlap with
another wall rectangle or a door or window. Pinch to accept the shown position.

**Add → Wall**: when the walls close off a space it becomes a room, planned or real. Under **Real**, one pinch
follows a wall end to end from Space Setup or the photo scan, square with the house, and
carries it to the corner. Pinch near both ends of a wall neither of them saw. At an opening, pinch the part above it: the
opening is found under its header. It counts only when it is clear from the floor to head height. **Done** opens
it, to name it and pick its floor and ceiling. If the ceiling has not been
measured, **Measure the ceiling** is right there.
With neither, go around the room and pinch each wall once, anywhere clear: the corners are worked out where
the walls meet, and the last wall closes the room. A second pinch on a wall makes it more exact. The
ceiling height is read on the way. For a doorway,
pinch the wall on each side of it.

**Add → Door** puts a door in a wall and opens its panel: **Panel**, **Flat** or
**Glass**, and a **Finish** (paint or wood), for this door or every door. A door in
a planned wall opens as you walk up and shuts behind you. A door in a real wall
stays open, so you can see through the hole.

**Add → Window** puts a framed window in a wall, in four sizes. **Egress** is
36 x 48 in with its sill at 36 in. Whether a window counts as a way out depends on how
far the one you buy opens, so check your local code.

### Editing what you select

The **Inspector** panel shows whatever you selected. Tap a wall’s length,
height or thickness to enter an exact dimension. **Move by** and **Add door**
stay in reach. **More** reveals height steps, framing, wall type, spacing
when available and **Plan to remove** for real walls. **Keep wall** stays visible
on a wall marked for removal.

For doors, pick a style and finish, tap **Width**, **Height** or **Center**, or change the hinge and swing.
**Left gap** and **Right gap** position the edge of a door, window or opening
from the corresponding wall end as you face it. The chosen end stays fixed
while the keypad is open. Windows and openings show sill height instead of door hardware. **More** reveals
width steps, duplication and conversion. **Less** returns to the compact view.

A room offers
its name, floor finish and ceiling (open joists, drywall or drop, painted or as
is, raised or lowered an inch at a time). A wall that splits a room leaves
its floor and ceiling on both sides.

Cabinets and other pieces put down about side by side close up with no gap. A chair or
stool put down by a table, desk or island turns to face it. The next item of a kind takes the
finish of the last one nearby, and so does the next cabinet. **Duplicate** finds a free spot beside
the item, or the other side of the bed for a nightstand. Before placing a floor object, flick the right stick left or right to turn it 15°.
The line along the wall shows the snapped footprint. Pinch to place it.
A gold line traces a floor move from its starting point. Drag a side or corner
to see the dimensions you are resizing. The turn handle shows the heading,
signed change and an arc marked every 15°. The arc turns mint when the object
settles exactly on a mark. Keep turning to move freely between marks.
The guides clear on release.
Select planned furniture and tap its width, depth or height to enter
an exact size. **Rotate 90°** and **Duplicate** are on the same panel.
Choose **More** for step-by-step adjustments, elevation, smaller turns,
locking and **Swap for...**, which puts another item in the same place. **Less** returns to the compact view. Every item can be locked against edits.

Editing works one way for everything: **pinch an object to select it, then use
its orbs.** A pinch never moves anything. Every selected object has a center
**move** orb; walls have corner orbs and a slide orb, doors and cut-outs edge
orbs, and boxes and hidden areas side and corner **resize** orbs, a top orb for
height and a flat **turn** puck. Hold an orb (trigger, pinch or grip) and move.
A move that has started keeps going even if the pointer crosses a panel.

### Finishing furniture

Select a planned item and open **Finish**. Pick the part (a vanity has **Top**,
**Cabinet** and **Handles**; a couch has **Body**, **Cushions** and **Legs**), then a
paint, wood, stone, metal or fabric. **Matte**, **Satin** and **Polished** set how shiny
it is. **Use on all cabinets** gives every planned cabinet the same finish, and works for
tops and handles too. **Remove** puts the part back as it came. An item Ask AI made
has the parts it named, or is finished whole when it named none.

### Realistic furniture with Ask AI

The built-in items are simple shapes, for planning quickly. Ask AI can go further:

- **Make it realistic**, on a planned item's panel, asks for a detailed version of that item at
  the same size and place. Finishes you chose stay on. Look it over, then **Apply** or **Discard**.
- **Add → Object → Make anything with Ask AI** starts a request for something that is not in the
  tabs. Describe it, or add a photo of one to copy.

What it makes is kept under **Yours**. How lifelike it is depends on the AI model you connected.

### Trying room finishes

Point at a floor swatch for a moment to preview it in the selected room.
Move away to restore the current floor, or tap to apply it. The selected room can preview a hidden floor layer without
changing your View settings. For measured open joists, tap a paint swatch
to see the depth-based ceiling preview.

### Seeing through real walls

Import a Hyperscape capture (the ZIP from `hyperscape-spz-tools`) on the flat
page with **Import photo scan**, then line it up with **Setup → Line up photo scan**
(Auto-align, Use this fit, or Other fit when rooms look alike). From then on:

- **Cut-outs, new doors and walls marked for removal** in real walls show the
  photo scan of what is behind them.
- **Add → Hide something real** removes a real object (a couch, a TV, a water heater) and shows
  what the scan says is behind it. This happens by itself, on the headset, with
  no AI. The box only has to point at the object: the app finds the object's own
  shape in the scan, so a box that is too big or crooked still leaves the couch
  beside the table alone. The floor, wall or furniture top it covered is rebuilt
  from the same surface around it, and its shadow is lifted. It takes a few
  seconds; until then, and without a scan, the planned finishes show. Large
  things that cover most of a surface (a sectional on a rug) leave little to
  rebuild from. In its panel, **Scan**, **Planned** or **Outline** picks what shows
  in its place, and **Show real object** brings it back. The area follows its
  furniture when a new room scan finds it moved, unless you lock it. As you walk
  up to it the real object comes back,
  from the top down, starting 3 ft away and all of it by 2 ft.

**Photo scan detail** (under Photo scan on the page, and in the headset's
Settings, once a photo scan is imported) draws the scan in cut-outs at a lower
resolution. 70%, the default, is about half the work for the headset's GPU and
looks the same on a real scan; 50% is faster and a little softer. It matters
most standing close to a cut, where the scan fills the view. Below Full the
headset runs at 90 Hz while the scan shows; at Full it holds 72 Hz.
`?splat=lowres:0.7` sets the resolution from the address instead, and
`?splat=hz:72` the rate.

The scan is optional. Everything else works without one.

### Ask AI

**Ask AI** is one window. Open it from the wrist, or from the panel of a wall, door,
room or object to ask about that thing. It opens in front of you every time, stays
where you put it while it is within reach, and comes along when you walk away.
Type, or tap **Dictate**.

With controllers there is a shortcut that skips the window: point at something, hold
the left **Y** button while you speak, and let go to send. The wall, door or object
you point at is what "this" means, and the spot the ray lands on is "here".
The answer appears as a card at that spot: its first sentences, **Apply** and
**Discard** when it proposes a change, and **Ask AI** to open the whole reply and
history. Speech uses the browser's own recognition (Quest Browser 158 and later).
If the browser cannot listen, the speech-to-text model in AI Setup takes over until
you reload. The debug report shows which one ran, as `voiceInput`.

Every proposal is checked against the plan before you see it: furniture that
overlaps other furniture or a real object the headset sees, runs into a wall,
blocks a door's swing or narrows a hallway. The assistant gets one chance to fix
it or explain why it is what you asked for; anything left shows as **Check:**
on the card and in the chat, with a **Check** label on that piece in the room.

**Ask AI** opens a chat panel in the room. Type or speak a request; attach up to
four camera photos, files, or marks you draw on surfaces. The assistant sees the
plan, your selection and where you are looking. Changes come back as a
**proposal**: preview it, switch individual changes on or off, compare with
**Show before**, adjust sliders and swatches, then **Apply** (one undo step),
**Save layout** or **Discard**. It can also define finishes and simple 3D
furniture models.

Connect a model in **AI Setup** on the flat page: OpenRouter (sign in or paste a
key), OpenAI, or any OpenAI-compatible endpoint, including a local one such as
Ollama. With no provider connected, **Local demo** shows how a proposal works (**Preview demo**). Keys stay in this browser's storage.
On OpenRouter, **Thinking** is Quick (low reasoning effort, about half the
wait) or Thorough (the model's own default, for tricky layouts).

### Measuring visible features

For a Quest 3 photo, hold your head still for the shutter. Ask for distances
between visible points on any shape. The assistant can sample an ordered
outline, measure individual spans and use the separate depth guide when
photo alignment is uncertain. Hidden surfaces need another angle. Treat
the results as estimates. For height, show the top and some of the surface
the object rests on. The assistant can subtract the nearby rug, countertop
or shelf elevation from a level top. A single point gives elevation relative
to virtual zero and cannot establish object height by itself.

### One-tap sizing

Choose **Measure → Object size** on the wrist, point the dot near the center of a physical
surface and pinch or pull the trigger once. Keep the whole face in view.
A teal frame shows the estimated extents of the connected surface, including
round or irregular shapes. Faint guides extend down only when a level top
has a consistent nearby lower surface. This is an estimate to that surface,
which may not be the object's base. A cabinet front gives face dimensions
only. Touching surfaces can merge and clutter can hide boundaries.

This runs on headset depth without capturing RGB, sending a request or
changing the plan. Tap **Object size** again to leave. The result stays in
session Recall and can be adjusted in Ask AI. **Measure** still saves a
two-point distance.

### Adjusting measurements in the room

Ask for dimensions of a visible object. A thin outline draws in and the
labels fade up. Reduced motion skips the reveal. When the Quest camera side
is unknown, the app compares candidate level outlines against depth changes
along the perimeter. If only size is supported, it can report a measurement
without pinning a questionable outline to the room.

Choose **Adjust** to reveal handles. Blue marks depth, amber a fit, and green
an edit. Drag with the right trigger, then raise your wrist to return.
**Undo move** reverses a correction. **Mark** stays separate from editing.

**Hide** puts the current outline away. **Recall** cycles through up to five
recent measurements with their edits for this session. The visible outline
supplies context for follow-up questions.

When you move about 6 inches while looking at a measured face, the app can
check its placement from another angle. It takes up to four additional
depth readings locally. Two distinct views must agree before the outline
slides into place. It moves at most once, keeps all lengths intact and
leaves manual edits alone. No new photos or AI calls are needed.

This browser remembers up to five named outlines per plan, including edited
points. A new session starts with nothing displayed. A fresh measurement
must match the name and the 3D corners before a correction can return.
Use **Undo move** to revert a restored correction or **New chat** to clear
the current plan's measurement memory. No photos or depth maps are stored
in this memory. It does not modify the saved plan.

### Replaying a camera capture

After the reply, leave mixed reality in the same tab and open **Layouts &
files → Troubleshooting → Export capture ZIP**. Keep the ZIP private. It
can include the camera image, room geometry, the debug report with the
latest reply, and local measurement data. `questions.json` lists each
photo question with its answer or error, the model set and the one that answered, the seconds it took and
every tool call. The last 30 shots stay in
memory, and one export holds them all, in folders `shot-01` (oldest) and
up. Removing a photo or starting a new chat keeps them. Clear them with
**Clear debug capture** or a reload.
The standard clipboard report does not contain the archive.

From a checkout with dependencies installed, run
`npx tsx scripts/replay-photo.ts /path/to/quest-capture.zip [shot]` to compare
recorded measurements with fresh point, span, surface and corner results
using the saved depth grid. No API key or headset is needed. The ZIP
contains capture.json with coordinate conventions and any missing
previews. The overlay assumes the right camera unless the stream names the left.
Unverified depth is available for diagnosis only.

### On the flat page

- **2D Plan & Takeoff**: a dimensioned floor plan with a room list, flooring
  totals, stud, plate and drywall estimates, and narrow-hallway warnings. Print,
  save as PDF or download as SVG.
- **Layouts & files**: export and import plan files, save and switch between
  your layouts, restore a previous plan, start over. **Export current layout**
  saves only the open layout. **Back up all layouts** includes every saved layout.
  Use **Import plan** to restore them. Keep the photo scan ZIP
  separately and reimport it when moving to another device.
- **Diagnostics**: **Copy debug report** and **Show frame rate**. The
  report ends with a frame profile: where each frame's main-thread time goes
  (each system and its steps, before-render hooks, each draw call, and the
  time between frames), as averages over the last four 5 s windows, labelled
  by clock time like the 2 s timeline, so what you did when can be matched up
  however long it took to open the report. **Run performance test** in the
  headset's Settings (Diagnostics) changes one thing at a time while you hold
  still (2 ms more main-thread work, the scan at 50%, the scan hidden, depth
  occlusion off) and puts each one's frame interval in the report, to tell
  whether the main thread or the GPU sets the frame rate.

Your plan saves automatically on the headset and stays anchored to your room
between visits (a persistent Quest anchor). The plan file format is version 3;
files from older versions of the app are not opened.

### Page address switches

| Add to the URL | Effect |
| --- | --- |
| `?dev` | Performance readout (fps, frame time, draw calls, triangles). |
| `?splat=…` | Scan rendering overrides for headset comparisons (see `src/capture/splat-settings.ts`). |
| `?sysoff=Name,…` | Skip systems by name, to bisect a headset problem. |
| `?xroff=feature,…` | Leave out XR features from the session request. |
| `?near=metres` | Override the camera's near plane. |

### Measuring the AI

`evals/` holds requests a person might make in a small test basement, each
with what a right answer changes. The basic set is single edits and questions
("make this wall 9 feet tall", "carpet the office", "how tall is this wall?").
The hard set needs more: several changes at once, furniture layouts that fit
around what is there (a home office, a home theater, a closet whose door must
clear the table), metric and relative sizes, "here" from where you look, a
king bed that cannot fit, and "paint it blue" with nothing selected.

`npm run eval` runs them against real models through the same code the headset
uses, repairs and plan check included, and writes a report per model to
`artifacts/ai-eval/`: pass rate, time, tokens, how much was cached, cost, plan
check rounds, and each reply.

```
AI_EVAL_KEY=sk-or-... AI_EVAL_MODELS=anthropic/claude-sonnet-5.5,google/gemini-3.8-flash AI_EVAL_SET=all npm run eval
```

`AI_EVAL_SET` is `basic` (default), `hard` or `all`; `AI_EVAL_CASES` picks case
ids; `AI_EVAL_THINKING=thorough` turns off Quick thinking. `AI_EVAL_PROVIDER` is
`openrouter` (default), `openai` or `custom` (with `AI_EVAL_BASE_URL`). In
GitHub, add the `AI_EVAL_KEY` secret and run the **AI eval** workflow from the
Actions tab. A unit test checks every case has a passable answer and that
plausible wrong answers fail, so a failing case means the model, not the test.

Last run (December 2026, OpenRouter, Quick thinking, all 28 cases):

| Model | Passed | Median reply | Cost per request |
| --- | --- | --- | --- |
| Claude Sonnet 5.5 | 27/28 | 3.3 s | about 1.1¢ |
| Gemini 3.8 Flash | 26/28 | 3.3 s | about 0.3¢ |
| Claude Opus 5.5 | 26/28 | 5.1 s | about 2.3¢ |
| DeepSeek V4.1 Flash | 25/28 | 3.4 s | about 0.1¢ |

About three quarters of the input was served from the prompt cache. Quick
thinking (low reasoning effort, the default in AI Setup) cut Sonnet's median
reply on the hard cases from 11.3 s to 5.2 s, and the home theater from 76 s
to 31 s, without passing fewer cases. The plan check sent back a door that
swung into the table, a closet door into its back wall and a sectional dropped
on the old couch; each model fixed them. DeepSeek ran out of output tokens on
the largest layout. The presets follow this order.

## Development

```sh
npm install
npm run dev          # IWSDK dev server + IWER emulator (https://localhost:8081)
npm run typecheck
npm test             # Vitest unit tests
npm run smoke        # headless emulator: boots the app and enters an AR session
npm run scenarios    # emulator scenarios in scripts/scenarios (or name some)
npm run build        # static site in dist/
```

IWER is IWSDK's in-browser XR emulator, so most work can be tested without a
headset. To try it on a Quest, run `npm run dev` and open the network URL it
prints in the Quest Browser on the same Wi-Fi, then accept the local
certificate warning.

**Splat benchmark.** `scripts/bench/cutout.html` (run with
`scripts/bench-cutout.mjs` in the managed browser) draws cut-out splats with
the app's own set builder, pruner and renderer from five eye positions, timed
with GPU queries, with exact fragment counts and an image diff between
variants. It uses a synthetic basement by default, or a real scan kept out of
git in `local-data/` (`?scan=/local-data/scan.spz&toplan=…&win=…`); `?free=`
renders a whole scan from one pose to compare with the hyperscape-spz-tools
viewer. `?stereo=1` checks the reduced-resolution pass for two eyes: both eyes
in one multiview draw (as on Quest) against one draw per eye, image for image.

`iwsdk.config.json` is the project authority (scene, assets, XR features).
See `AGENTS.md` for the IWSDK conventions this project follows.

### Layout

```
src/index.ts        World.create() and system registration (order matters)
src/core/           plan model and pure logic, no three.js; unit tested
  plan.ts             zod schema; everything stored in inches, in plan space
  store.ts            undo/redo via Immer patches; EditBlocked cancels an edit
  ops.ts              walls, openings, fixtures, rooms as draft edits
  proposal.ts         assistant proposals: typed changes, preview and review
  roomScan.ts         Quest Space Setup -> walls, doors and fixtures
  scanFit.ts          placing an imported capture against known walls
  splatVisibility.ts  cutPrune.ts  cutSplatData.ts   see-through splat prep
src/app/            plan session (load, autosave, variants), floor space, debug report
src/input/          pointer routing, panel hits, dragging, haptics and sounds
src/tools/          room tools: walls, real walls and doors, cut-outs, rooms, editing
src/plan/           plan drawing in AR, alignment, room lock, ceilings, hidden areas
src/capture/        capture import (OPFS), scan alignment, cut-out splat renderer, workers
src/ai/             provider config, client, prompt, voice, image fill
src/ui/             panels, chat, keyboard, labels, HUD, spatial surfaces
src/page/           flat-page companion and 2D plan
src/workspace.ts    the in-room assistant panel
src/inspector.ts    the selection panel
src/menu.ts         the wrist dock
public/ui/          UIKitML panels
public/scenes/      scene composition
tests/              Vitest unit tests
scripts/            smoke test, emulator scenarios, CI helpers
```

### CI and deploy

`Test` runs typecheck, unit tests, a production build, the smoke test and the
emulator scenarios, split into time-balanced shards, on pull requests and pushes
to `main`. A push to `main` whose tree already passed on a PR reuses that
evidence. When `Test` passes on `main`, `Deploy to GitHub Pages` publishes that
exact build.

## License

MIT
