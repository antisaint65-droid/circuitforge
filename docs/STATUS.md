# Status

Version 0.8.0: Phase 7, the guardrail engine. The Component Library, the Schematic Studio and the 3D PCB Studio work. What each version changed is in [RELEASES.md](RELEASES.md).

Test results belong to a commit, so they are not copied here. See the [CI runs](https://github.com/antisaint65-droid/circuitforge/actions/workflows/ci.yml).

## Complete

- **Hub:** create, open, search, recent projects, five templates, recent activity, links to all six studios
- **Projects:** import, backup, duplicate, delete, checkpoints, project settings, a read-only list of parts and nets
- **Revisions:** what each save changed, from which studio, and when
- **Workspace:** the same header and panel on every project page and studio
- **Settings:** learning (with studio overrides), theme, motion, rendering, performance, offline copy, units, what each studio shows first
- **Search:** projects, studios, settings, templates and library parts, and the parts and nets of the open project
- **Component Library:** search, categories, filters, compare, make and edit parts with symbols, footprints and ratings, versions, sources, checks, KiCad and CircuitForge import and export, 3D model files. See COMPONENT_LIBRARY.md.
- **3D PCB Studio:** place, move, turn, flip and lock parts; board size, corners, holes, 2 to 12 copper layers, thicknesses and colours; X-ray, exploded and sliced views; net highlighting; a part inspector. See BOARD_STUDIO.md.
- **Schematic Studio:** sheets inside sheets, parts, wires with explicit ends, junctions, labels, power signs, no-connect marks, a part and net inspector, and updating the board after a look at what changed. See SCHEMATIC_STUDIO.md.
- **KiCad projects:** import from KiCad 6 to 10 and export for KiCad 8 and later, compared with the real KiCad. See KICAD.md.
- **Engineering core:** models, connectivity, transactions, commands, events, recovery, migrations. See ENGINEERING_API.md.
- **Guardrails:** 50 checks of the board, the circuit, part ratings and the project data, with reasons, fixes and a way to the spot; manufacturing profiles, your own rules, voltage domains and severities. See GUARDRAILS.md and ELECTRICAL_RULES.md.

## Placeholders

Test Bench, Firmware and Mechanical. Each says so, lists what is planned, and shows real counts from the project. None has working tools.

Inside the library, one thing is a port with nothing behind it: STEP conversion.

## Works, with limits

- **Rendering quality** controls interface animation, the 3D board and the library's 3D preview.
- **Battery saver** limits heavy jobs and holds background work. The app has little of either so far. Its thresholds have not been tuned on a phone.
- **Per-studio settings** cover lessons and the first view, because there is nothing else to set yet.
- **Search** does not look inside projects that are not open.
- **The revision log** cannot restore a revision; checkpoints do that. Saves made before 0.3 are not in it, and those made with 0.3 say less.
- **KiCad projects** lose some things on the way in and out. Each time, the person sees which. KICAD.md has the full list.
- **Buses** from KiCad are shown and cannot be drawn.
- **The board cannot change the schematic** yet. Only the shape of that is fixed.
- **Tracks, vias and copper pours** are shown but cannot be drawn yet.
- **AC voltage** is not screened at all. This is a high-priority requirement, and must be in place before simulation is connected in Phase 8: see [AC_VOLTAGE.md](AC_VOLTAGE.md).
- **Speed on a real phone** has not been measured. GUARDRAILS.md has figures from a computer.
- **Copper areas** are checked by their outlines. Connections that only an area completes are marked as not confirmed. The gaps inside them are not worked out yet, and the app says so.
- **Good-practice checks**, such as pull-ups and decoupling, go by names and pin types and can be wrong.
- **3D models** are GLB or GLTF. STEP and compressed files are stored and not shown. The library's own preview is a simple check view.
- **Undo history** is lost when the app closes.

## Not implemented

The other studios' tools, simulation, firmware building, manufacturing files, native builds, cloud sync, and live notice of changes in other tabs. For missing electrical checks, see ELECTRICAL_RULES.md.

## Performance debt

Known, not fixed, and to be worked on.

| What | Measured | Cause | Ways to fix it |
|---|---|---|---|
| Each edit of a very large project stops the page | About 0.6 s with 1,600 chips and 21,920 tracks, and 0.1 to 0.25 s with 400 chips. Desktop Chrome, page slowed down four times | The edit itself, on the page: checking the project's data, saving it, and copying it to the worker. The design checks are not the cause | Check and send only the parts that changed. Measure on a phone first |

`tests/e2e/load.spec.ts` prints the figures for 100 and 400 chips on every CI run. For the largest board, run it with `LOAD_SIZES=1600`. It sets no limit on project size.

## Next

1. The project owner tries 0.8.0 on an Android phone.
2. Phase 8, the Test Bench, starts only with the owner's approval. **AC voltage screening comes first:** simulation must not be connected before the app can tell DC, AC and unknown voltages apart. See [AC_VOLTAGE.md](AC_VOLTAGE.md).
