# KiCad

Whole KiCad projects come in, and CircuitForge projects go out. Single symbols and footprints are in [COMPONENT_LIBRARY.md](COMPONENT_LIBRARY.md).

## What has been tested

CI can run the **real KiCad** on KiCad's own demo projects: start the `CI` workflow by hand. `scripts/kicad-check.sh` has KiCad export each netlist, and compares it with this app's nets pin by pin. It then has KiCad open the files this app wrote.

| KiCad version | Its projects come in | Files from here open in it |
|---|---|---|
| 5 or earlier | No. Save the project from KiCad 6 or later first | No |
| 6.0 | Yes. Nets checked with KiCad 7, because KiCad 6 has no command line | No |
| 7.0 | Yes | No |
| 8.0, 9.0 | Yes | Yes |
| 10.0 | Yes | Yes |

Files from a later version are read, with a warning. This is what was tested, not a promise about every project.

## Coming in

Choose a `.zip` of the project folder, or its `.kicad_pro`, `.kicad_sch` and `.kicad_pcb` files together. A `.net` netlist in KiCad's own format also works. The result is always a **new** project, made only after the person has seen what was left out.

| From KiCad | Here |
|---|---|
| Sheets, sheets inside sheets, one file used several times | A sheet for each use |
| Symbols with sections, turns and mirrors | Parts, with their own copy of the symbol |
| Wires, junctions, labels, power symbols, no-connect marks | The same, with explicit ends |
| "Do not populate" and "Exclude from board" | The same marks |
| Buses, bus groups and aliases | Every net in them, worked out. The lines are only shown |
| Footprints, front and back | Exact pads, placed, turned and locked as they were |
| Straight tracks, through vias, copper areas | The same. Areas keep outline, net and layer |
| Curved tracks | Straight pieces within 0.005 mm of the curve |
| Board edge, layers, thicknesses, mask colour | The same |
| Net classes, their patterns, basic limits | The same, except that a class never asks for more than its nets already have |
| Limits for via size, copper rings and holes | Your own rules for the whole board |

### Not carried across

Each of these is listed for the person when it happens.

- Text, pictures and drawn notes on sheets; text and drawings on the board
- Copper drawn as a graphic, custom pad shapes (drawn as plain pads), cut-outs inside the board
- Fill, gaps, priority and heat relief of copper areas; keep-outs; teardrops
- Custom rules (`.kicad_dru`), net class markers on wires, alternate pin functions, simulation settings, "Exclude from bill of materials"
- 3D models, which are only named in the files

### Refused

- **The board only**, keeping the schematic: blind, buried or micro vias; copper layer counts other than 2, 4, 6, 8, 10 and 12; a board saved before KiCad 6
- **The whole import:** a missing sheet file, a part with no symbol in the file, a sheet that contains itself, damage, files over 25 MB, more than 100 MB together

If the nets cannot be worked out for certain, the import stops. It does not guess.

## How position becomes connection

KiCad joins things by where they are drawn. `schematicImport.ts` is the one place in the app that reads position that way. It follows KiCad's rules once, then writes down explicit wire ends:

- ends that meet, and pins on pins, are joined
- a junction or label part-way along a wire joins it; another wire's end there does not
- a local label joins within its sheet; a global label, a power symbol and a hidden supply pin join everywhere
- a sheet's connection joins the label of the same name inside; buses pair by place, groups by name
- before KiCad 8 a power symbol's pin names its net, and from KiCad 8 its value does

Local names that repeat on several sheets keep KiCad's long name, such as `/Amp/IN`, because here one name is one net.

## Untrusted files

- Files are parsed, never run. Reading happens in a worker that ends with the job.
- A `.zip` is refused whole for a name that leaves it (`..`, an absolute path, a drive, a backslash), a link, a password, a doubled name, or entries that overlap.
- A `.zip` may hold 2000 entries. Unpacking stops at 25 MB for one file and 100 MB in all, counted as the bytes come out, whatever the zip claims.
- The finished project passes the same schema and structural checks as any saved project before the person can keep it. No existing project or library part is touched.

## Originals

The files that were read are kept byte for byte beside the project, in the `records` store, and can be saved again from the project page. Edits never reach them. They are not in backup files, and they go when the project is deleted.

## Going out

The export holds the project, sheets, board, symbol library and footprint library, in KiCad 8's format, as one `.zip`. Parts that were never drawn go on a sheet of their own, with a name on every pin.

A drawing that is right here could mean something else in KiCad. So every export is read back by the importer and its nets are compared with the project's, pin by pin. If they differ, the wires are left out and every pin carries its net's name instead. If they still differ, no files are made.

KiCad's own rule check can say more about an exported board than about the original. Limits for the whole board go with it, from the project, your own rules and the manufacturing profile. Where none is set for via size, rings or holes, KiCad's defaults apply. Rules for one net, class or layer do not go. Copper areas are unfilled until you press **B**, which leaves vias looking unconnected.

KiCad names a net that nobody named after one of its pins, by rules of its own. Those names can differ between the exported board and schematic until KiCad updates the board. The connections do not.

Not written: ratings and sources, voltages, domains, differential pairs, rules for single nets or layers, changed severities, firmware, simulation, manufacturing jobs, bus lines, and the fill of copper areas (press **B** in KiCad).

## The code

| File in `shared/kicad/` | Does |
|---|---|
| `zip.ts` | Reads zips strictly, writes them plainly |
| `projectImport.ts` | Picks the files, reads settings, builds and checks the project |
| `schematicImport.ts`, `buses.ts` | Sheets, parts and connections |
| `boardImport.ts` | Footprints, copper, edge |
| `netlist.ts` | `.net` files |
| `projectExport.ts` | Writes everything, and reads it back |
| `project.worker.ts` | Runs the above beside the page |
