# CircuitForge 3D Studio

Lay out the board and see it in three dimensions.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `pcb` |
| Reads | `definitions`, `components`, `connectivity`, `pcb`, `mechanical` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `gateway.update(slice, change)`, which rejects any slice not listed under Edits.

## Notes for whoever builds it

Rendering uses Three.js through React Three Fiber. Import both only from inside this folder, so they stay in this studio's lazy chunk and never slow the Hub down.
