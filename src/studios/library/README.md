# CircuitForge Component Library

Find parts, or make your own, with symbol, footprint and 3D model together.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `definitions` |
| Reads | `definitions`, `components` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `gateway.update(slice, change)`, which rejects any slice not listed under Edits.

## Notes for whoever builds it

Works without an open project. Placing a part copies its definition into the project, so a later library edit cannot silently change a finished board. Use `embedDefinition` to place and `updateProjectDefinition` to update; the ownership rules are in `docs/DATA_MODEL.md`.
