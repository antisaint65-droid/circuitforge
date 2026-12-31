# Simulation infrastructure

**No simulator is installed.** Version 0.8.1 has the places, limits and rules that one needs. Nothing in the app calculates a voltage or a current, and the Test Bench is still a placeholder. The one "engine" in the repository is a synthetic load for the performance test. It never looks at a circuit.

| Works today | Only an interface |
|---|---|
| The queue, budgets, time limits, cancelling, worker recovery | Engines for DC, sweeps, transient and AC analysis |
| Snapshots, and refusing results for a circuit that changed | Digital logic and behavioural models |
| Size limits, checking of results, handing over arrays | Voltage conditions (`voltage.ts`), which nothing uses yet |
| Easing the 3D view while heavy work runs | The screen that offers a smaller scope or a larger budget |

## Who does what

```mermaid
flowchart TB
  person["Person: profile in Settings"] --> manager
  phone["Browser: page hidden, battery, cores"] --> manager
  manager["DeviceResourceManager<br/>one for the whole app"]
  manager --> now["At once<br/>checks"]
  manager --> general["General queue, 1 to 4 at a time<br/>imports, exports, library, 3D models"]
  manager --> sims["Simulation queue, 1 at a time"]
  now --> vworker["Checks' worker<br/>kept, one job at a time"]
  general --> fworker["File workers<br/>one for each job"]
  sims --> service["SimulationService<br/>budget, clock, stale results"]
  service --> eworker["Engine worker<br/>one for each run, then ended"]
  manager -- "heavy work is running" --> view["3D view: fewer dots, 30 pictures a second,<br/>shadows only when something changes"]
  save["Saving and recovery"] --- none["Never queued"]
```

- A simulation never takes a place that a check, a save, an import or an export needs, whatever the profile.
- Work that is stopped and does not end loses its place after 5 seconds. Imports and exports have a limit of 5 minutes at work. So nothing can wait for ever.
- The easing of the 3D view is worked out from what is running. Nothing is stored, so there is nothing to restore wrongly: it ends when the work ends, fails or is cancelled. Anti-aliasing and the detail of models and textures stay as they are, because changing them starts the view again. There is no post-processing.

## Budgets

| For one run | Performance | Balanced | High Fidelity | Never more than |
|---|---|---|---|---|
| Time at work | 30 s | 60 s | 180 s | 600 s |
| Time out of sight | 30 s | 120 s | 300 s | 600 s |
| Result | 16 MB | 64 MB | 128 MB | 256 MB |
| Memory of an engine | 128 MB | 256 MB | 512 MB | 1,024 MB |
| Intermediate data | 32 MB | 128 MB | 256 MB | 512 MB |

**All of these are provisional**, the memory figures above all. They were chosen without a phone to measure on, and stay as they are until results from a Samsung Galaxy S24 Ultra have been reviewed. No engine is added before that. They limit one run and not the size of a project. A request can ask for more than its profile gives, up to the last column. A low battery or a hot phone gives every profile the first column.

A profile never changes the request. The same circuit, steps and outputs go to the engine under each one, and a test holds it to that. When a run does not fit, it is refused or stopped, with what can be done: a smaller scope, a larger budget, later, or cancel. It is never made coarser in silence, and half an answer is never shown.

**Time and sleep.** Time is counted in small steps. A gap means that the phone slept, or that the page was very busy. Nobody can tell which, so a gap counts for 5 seconds at most. A run that goes on out of sight has a limit of its own, to save the battery.

**Memory.** Only WebAssembly memory can be given a hard limit, by the engine that makes it. The figures for memory and intermediate data are passed to the engine, which must keep to them. The page cannot measure or enforce them.

## Which circuit a result belongs to

The saved revision is not enough. An edit changes the circuit before it is saved, and a save changes the revision and not the circuit. So a snapshot carries:

| Mark | What it does |
|---|---|
| `generation` | Names this exact design while the app is open. An edit to parts, their definitions or nets gives another at once. Undo gives the old one back. Moving a part on the board does not count |
| `digest` | SHA-256 of everything in the snapshot, to recognise the circuit after a restart |
| `revision`, `hadUnsavedChanges` | For people to read. Never used to decide |

The generation is compared at the last moment before a result is given out. If it differs, the numbers are dropped and the outcome is `outdated`. Settings of a run, such as its time step, are part of the result itself.

A result is not put in the project. `simulation_result` records are beside it, and only if something saves one. A record without a digest counts as out of date.

## Adding an engine

1. Implement `SimulationEngine` (`engine.ts`).
2. Serve it from a worker with `serveEngine` (`host.ts`). Call `confine()` once it has loaded.
3. Pass it to `createSimulationService` in `app/services.ts`.

The host and the page both check the answer: its form, equal lengths, no `NaN` or infinity, and its size. The host does so before anything is sent. Arrays are handed over and not copied. Arrays inside WebAssembly memory are copied out first, because that memory cannot be given away.

It works without `SharedArrayBuffer`, threads or cross-origin isolation, and so on GitHub Pages, offline and in Capacitor.

## Security

**A Web Worker is not a sandbox, and neither is WebAssembly by itself.** A worker has a memory of its own and cannot touch the page. It can still use the network and this site's storage. WebAssembly can do nothing but calculate, until the script around it gives it functions to call.

What is in place:

- An engine gets a snapshot: parts, pins, nets, values and ratings. No project name, notes, board, files or other projects. It cannot write to the project.
- `confine()` takes away `fetch`, sockets, `importScripts`, IndexedDB, caches, channels and further workers. A test in a real browser checks it.
- Each run has a new worker, so nothing stays from one run to the next.
- Results are treated as untrusted. Imported files are data and are never run.

What remains:

- **`import()` cannot be taken away.** Script inside a worker can load more script, and an address can carry data out. Only a `Content-Security-Policy` header on the worker's own file stops that. GitHub Pages cannot send one, and a policy in the page's HTML does not apply to its workers.
- `confine()` runs in the same script as the engine, so it guards against mistakes and imported data, and not against a hostile engine.
- Storage belongs to the site's origin. Everything published under `antisaint65-droid.github.io` shares it.
- A worker can use all of the phone's memory before anyone notices. The browser then ends it or the page. Saved work is safe, and unsaved edits are in the recovery journal.

So, for any future engine:

1. It is built from source that was read, with a fixed version, and shipped with the app. Never loaded from elsewhere, and never supplied by a project.
2. It gets only the functions it needs: memory with a maximum, a clock and a way to report. No file system, network or environment.
3. SPICE netlists can name files to include and commands to run. The text it is given is written by CircuitForge, and `.include`, `.lib`, `.control` and shell commands from an import are refused.
4. If the app moves to a host that can send headers, or to Capacitor, set `Content-Security-Policy: default-src 'none'; script-src 'wasm-unsafe-eval' 'self'` or stricter for the engine's worker.

## What is physics and what is only a picture

The 3D view shows shape, material, light and shadow. None of it is a calculation. Parts move by exact geometry and placement rules. There is no simulation of electrons, solder, fields, heat flow or falling parts, and nothing drawn may be presented as one.

## Ready for Phase 8B?

| Phase 8B needs | State |
|---|---|
| DC, RMS, peak, transient and unknown kept apart, with what each is measured against | The types are there (`voltage.ts`), and a test shows that none can pass for another. **The project cannot store them** |
| A new project format, commands and screens for them | Not started. Needs approval, because projects saved with it will not open in 0.8.1 |
| Limits with a source | Not started. Someone must read the standards. No limit was added |
| A way to run an engine safely | Ready |
| Simulated values kept apart from stated ones | Ready in the types (`origin`). Not connected to the checks, on purpose |

**Ready to plan Phase 8B.** [AC_VOLTAGE.md](AC_VOLTAGE.md) comes first: no simulated value may reach the checks before that is done.
