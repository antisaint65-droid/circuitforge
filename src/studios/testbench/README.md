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

Implement `SimulationEngine` from `shared/simulation/engine.ts`, in a worker. A run takes a neutral netlist, never the project document.
