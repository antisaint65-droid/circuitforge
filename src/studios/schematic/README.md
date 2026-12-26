# CircuitForge Schematic Studio

Draw the circuit that every other studio works from. How it works is in `docs/SCHEMATIC_STUDIO.md`.

| | Project data |
|---|---|
| Edits | `definitions`, `components`, `connectivity`, `schematic`, `shapes`, and `board.sync` on the board |
| Reads | The above and `pcb` |

## Files

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` holds the tools, dialogs and tabs, and turns taps into commands.
- `SheetView.tsx` draws a sheet and reports taps, drags and keys. It decides nothing.
- `sheetItems.ts` finds what a finger landed on, and free paper. It has no React.
- `state.ts` holds this studio's own view state. Design data stays in the project.

Every change goes through a typed command. The commands are in `shared/engineering/schematicCommands.ts`, and what a wire joins is in `shared/schematic/graph.ts`.
