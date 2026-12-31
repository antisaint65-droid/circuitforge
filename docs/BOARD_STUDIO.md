# 3D PCB Studio

Draws the project's board and edits it. It keeps no design data of its own: every change is a command (see ENGINEERING_API.md), so undo, the revision log, recovery and checks work as they do everywhere else.

## Files

| File | What it does |
|---|---|
| `shared/pcb/board.ts` | Outline, corners, stackup |
| `shared/pcb/ratsnest.ts` | Connections still to route |
| `studios/board3d/Studio.tsx` | The screen, and what happens without 3D |
| `View3D.tsx` | The only way in to Three.js: canvas, camera, light, touch |
| `boardScene.ts` | Project to 3D objects, layers, picking, highlighting |
| `packageShape.ts`, `packageGeometry.ts` | Which body a part has, and its shape |
| `models.ts` | Library GLB and GLTF files |
| `paint.ts` | Solder mask, print and copper pours |

## What it stores

Format 5 adds three optional fields to `pcb`: `corners`, `appearance` and `stackup`. Absent means nobody has said. Version 0.5.0 projects open unchanged, and 0.5.0 refuses a format 5 project instead of damaging it.

`stackupOf` marks thicknesses as `stated: false` when nobody entered them or they no longer add up. Show those as assumed.

## Generated bodies

A part without a usable model gets a body drawn from its package size and pads. The inspector always says "Generated from package dimensions" and names any size that was guessed. Never describe one as the maker's model.

## What the picture does not prove

- Solder is only for looks.
- A copper pour is a preview: the zone less its clearances. It has no thermal reliefs, keeps loose islands, and is checked by its outline only. See [GUARDRAILS.md](GUARDRAILS.md).
- Vias go through every layer. Blind and buried vias are not in the format.
- No check looks for overlapping parts, parts off the board, or copper and holes near the edge.

## Drawing and power

Pictures are drawn only when something changes. The Hub's rendering, motion and battery settings decide the rest through the resource manager:

| | Full | Reduced |
|---|---|---|
| Dots | Up to 2 for each screen dot | 1 |
| Smooth edges, shadows, reflections, solder | Yes | No |
| Pictures a second while moving | As the screen allows | 30 at most |
| Library models | Up to 400,000 triangles | Up to 20,000, then the generated body |

Repeated parts, vias and barrels are instanced. Tracks and pads are joined into one shape for each layer.

The renderer is kept offline from its first use, not at install, because it is larger than the rest of the app. Updates bring the new one along.

## Rules for changes

- Import `three` only in this folder, and only behind `View3D.tsx`. `verify-dist.mjs` fails the build otherwise.
- Anything with a `dispose` goes in a `Bin`. A test counts what is given back.
- Test edits through the project, not the picture.
