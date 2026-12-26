# CircuitForge Schematic Studio

Draw the circuit that every other studio works from.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `definitions`, `components`, `connectivity`, `schematic`, `shapes` |
| Reads | `definitions`, `components`, `connectivity`, `schematic`, `shapes` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `api.execute(command)`; see `docs/ENGINEERING_API.md`. For data with no command yet, use `gateway.transact`. Both reject anything not listed under Edits.

## Notes for whoever builds it

This studio owns connectivity edits. Change nets through `shared/connectivity/operations.ts`; wires only draw them. To merge nets use the `net.merge` command, which checks they are compatible and moves tracks and probes too.
