# CircuitForge Test Bench

Simulate the circuit and measure it with virtual instruments.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `simulation`, `faults` |
| Reads | `definitions`, `components`, `connectivity`, `simulation`, `faults` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `api.execute(command)`; see `docs/ENGINEERING_API.md`. For data with no command yet, use `gateway.transact`. Both reject anything not listed under Edits.

## Notes for whoever builds it

Start runs through `services.simulation`, with a snapshot from `takeSnapshot`, never the project document. How to add an engine is in `docs/SIMULATION.md`. AC voltage comes first: see `docs/AC_VOLTAGE.md`.
