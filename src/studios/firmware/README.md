# CircuitForge Firmware Studio

Write the code that runs on your board.

**Status:** placeholder. Nothing below the placeholder screen is implemented.

| | Project data |
|---|---|
| Edits | `firmware` |
| Reads | `definitions`, `components`, `connectivity`, `firmware` |

## Interface

- `index.ts` exports `manifest`, the only file the app may import.
- `Studio.tsx` is loaded on demand and receives `StudioProps`.
- `state.ts` holds this studio's own view state. Design data stays in the project.
- Changes go through `api.execute(command)`; see `docs/ENGINEERING_API.md`. For data with no command yet, use `gateway.transact`. Both reject anything not listed under Edits.

## Notes for whoever builds it

Implement `FirmwareToolchain` and `DeviceTransport` from `shared/firmware/toolchain.ts`. Flashing needs hardware access that differs between browsers and native apps, so keep it behind the transport.
