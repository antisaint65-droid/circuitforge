# CircuitForge 3D PCB Studio

Place parts on the board and look inside it in three dimensions.

**Status:** working. See [docs/BOARD_STUDIO.md](../../../docs/BOARD_STUDIO.md).

| | Project data |
|---|---|
| Edits | `pcb`, `designRules`, `manufacturing`, and by single command: add a part, update a part's version, mounting holes |
| Reads | `definitions`, `components`, `connectivity`, `pcb`, `mechanical`, `shapes`, `designRules`, `manufacturing` |

`index.ts` exports `manifest`, the only file the app may import. `state.ts` holds how the board is being looked at, never design data.
