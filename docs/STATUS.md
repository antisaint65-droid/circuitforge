# Status

Version 0.8.1: Phase 8A, the infrastructure for simulation, on top of the guardrail engine. **There is no simulator yet.** The Component Library, the Schematic Studio and the 3D PCB Studio work. What each version changed is in [RELEASES.md](RELEASES.md).

Test results belong to a commit, so they are not copied here. See the [CI runs](https://github.com/antisaint65-droid/circuitforge/actions/workflows/ci.yml).

## Complete

- **Hub:** create, open, search, recent projects, five templates, recent activity, links to all six studios
- **Projects:** import, backup, duplicate, delete, checkpoints, project settings, a read-only list of parts and nets
- **Revisions:** what each save changed, from which studio, and when
- **Workspace:** the same header and panel on every project page and studio
- **Settings:** learning (with studio overrides), theme, motion, rendering, performance, offline copy, units, what each studio shows first
- **Heavy work:** profiles, budgets, a queue for simulations, time limits, and a 3D view that eases off meanwhile. See SIMULATION.md.
- **Performance test:** measures the app on this device when asked. See BENCHMARKING.md.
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
| Each edit of a very large project stops the page | About 0.4 s with 1,600 chips and 21,920 tracks, and 0.1 s with 400 chips. It was 0.85 s and 0.15 s in 0.8.0. Desktop Chrome, page slowed down four times | Mostly the browser copying the whole project, once to storage and once to the checks' worker | Send and store only the slices that changed. Measure on a phone first |
| **Incremental 3D updates:** the 3D view builds the whole board again after each edit | Not measured on a phone. The performance test reports it as "3D: building the board" | `BoardScene.setProject` throws the scene away and makes a new one | Change only the parts, tracks and vias that an edit touched. Until then, large boards are slow to edit in 3D |

`tests/e2e/load.spec.ts` prints the figures for 25, 100 and 400 chips on every CI run. For the largest board, run it with `LOAD_SIZES=1600`. Until 0.8.1 it measured only Undo, which skips the safeguards of an edit, so the 0.6 s once given here was too low. It sets no limit on project size.

## Next

1. The project owner runs the performance test on a Samsung Galaxy S24 Ultra: [BENCHMARKING.md](BENCHMARKING.md).
2. The results are reviewed, and the provisional budgets in [SIMULATION.md](SIMULATION.md#budgets) are set from them.
3. Only then can the owner approve Phase 8B. No simulator is installed before that. Whether the app is ready for it is in [SIMULATION.md](SIMULATION.md#ready-for-phase-8b). **AC voltage screening comes first:** simulation must not be connected before the app can tell DC, AC and unknown voltages apart. See [AC_VOLTAGE.md](AC_VOLTAGE.md).
