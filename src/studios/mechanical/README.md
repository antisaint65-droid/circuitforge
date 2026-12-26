# CircuitForge Mechanical Studio

Fit the board into an enclosure that goes together.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `mechanical` |
| Reads | `definitions`, `components`, `pcb`, `mechanical` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `api.execute(command)`; see `docs/ENGINEERING_API.md`. For data with no command yet, use `gateway.transact`. Both reject anything not listed under Edits.

## Notes for whoever builds it

Hole and cut-out positions share the board's coordinate system. The board outline belongs to the PCB slice, which this studio only reads.
