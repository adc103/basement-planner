# Basement Planner interaction review

This review covers the nine immersive panels, the tools reached from the wrist, and the browser companion. It distinguishes what the code does from questions that require a person wearing a headset. The reference was the English interaction text from Meta Layout. Its short action prompts informed the dwell hints here.

## Changes in this pass

| Surface | Friction | Decision |
| --- | --- | --- |
| Selection handles | Similar dots move corners, slide walls, and change one or two dimensions. | Name the action after a 550 ms pause. Use the existing dimension label and give it back immediately on press. |
| Wall inspector | Length and both height nudges compete for space. The summary repeats all three numbers. | Pair length with thickness, center height between its nudges, and preserve information about how the scan inferred thickness. |
| Doors, openings and windows | Dimensions repeat in the summary. The heading calls a window an opening. | Use the summary for editing guidance or cut status. Show the selected type and let the heading wrap. |
| Inspector and keypad | The keypad moved forward each time and the inspector returned to its old position after a keypad move. The selection line could point at a hidden panel. | Share a pose on handoff and hide the line during entry. Recover an out-of-reach panel in front of the viewer. |
| Imported scan | The movable panel lacked the grip indicator used by the other floating panels. | Add the same held feedback and shorten the alignment guidance. |
| Browser companion | A narrow pane can push the final tab to a separate row. | Use three wrapping columns based on available pane width, including when the desktop view shares space with the canvas. |

## Other surfaces and tools

| Surface | Decision and headset check |
| --- | --- |
| Welcome, room import and alignment | Keep the existing saved-room and manual paths. Check recovery with a missing room after restarting the headset. |
| Wrist, Add, View, history and active tools | Keep fixed action positions and the existing footer. Check the tray with the wrist close to the face and while switching between door presets and wall runs. |
| Wall drawing, openings, cutouts and room names | Keep the accepted-corner ripple, wall contacts and existing snapping. Check that the new hint gives way to live numbers during a fast drag. |
| Objects, pins, soffits and hidden areas | Keep direct furniture grabs, the compact editor and persistent handles. Verify the top and side labels at oblique angles, especially near the floor. |
| Measure and Size | Keep manual spans and estimated bounds distinct. Compare them on an irregular object before combining their entry points. |
| Ask AI, review, camera and marking | Keep chat, capture and review states separate. Check that an open review leaves the plan visible while walking around it. |
| Text keyboard and spatial AI options | Keep native targeting, press-time key entry and the existing panel grips. Check the bottom row from a seated position. |
| Settings | Comfort controls and diagnostics share one tall panel. Check reach with variants and scan options present together before adding another page. |
| Plan, takeoff, AI setup, variants and restore | Keep plan exports conditional on content. Preserve tab navigation, explicit saves and recovery actions. Test narrow widths with long layout names. |

The first physical test should follow one uninterrupted task. Draw two walls, change one height, move the keypad, cancel and reopen it, add a door, and adjust furniture nearby. Watch for hand occlusion, labels that obscure the next grip, or unexpected movement after release. Repeat with hand tracking and controllers.
