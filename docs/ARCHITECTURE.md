# Architecture

CircuitForge is a modular monolith: one app and one build, split into modules whose boundaries are tested. A studio can be rebuilt, or later moved to its own package, without touching the others.

## Diagram

```mermaid
flowchart TB
  app["app/ · start-up, wiring, shell"]
  hub["hub/ · Hub, projects, settings"]
  subgraph studios["studios/ · loaded on demand, never import each other"]
    direction LR
    sch[Schematic] ~~~ b3d[3D Studio] ~~~ tb[Test Bench] ~~~ fw[Firmware] ~~~ lib[Library] ~~~ mech[Mechanical]
  end
  subgraph shared["shared/"]
    direction TB
    engineering["engineering/ · typed commands, queries, events, models"]
    contract["studio/ · manifest and gateway"]
    project["project/ · document, transactions, undo, store, repository"]
    domain["components · connectivity · schematic · pcb<br/>simulation · firmware · mechanical"]
    services["validation · education · settings · kicad · resources"]
    storage["persistence/ · storage port"]
  end
  idb[("IndexedDB")]
  worker[["Web Worker"]]

  app --> hub
  app --> studios
  hub --> shared
  studios --> engineering
  studios --> contract
  engineering --> project
  contract --> project
  project --> domain
  project --> storage --> idb
  services --> domain
  services -. "checks run in" .-> worker
```

## Folder structure

```text
src/
  main.tsx                 entry point
  app/                     services.ts wires everything; studios.ts lists the studios;
                           WorkspaceBar, StudioScreen, appearance and offline support
  hub/                     dashboard, projects, project page, revisions, search, settings
  studios/
    schematic/ board3d/ testbench/ firmware/ library/ mechanical/
      index.ts             manifest: the studio's public face
      Studio.tsx           screen, loaded on demand
      state.ts             the studio's own view state
      README.md            interface and build notes
  shared/
    engineering/           the API studios use: commands, queries, events, model names
    core/                  ids, units, geometry, Result, runtime schema
    components/            part definitions, packages, ratings, sources, placed parts, ownership rules
    library/               the component library: storage, versions, search, checks, import, 3D files
    connectivity/          nets, net classes, merge rules, net operations, netlist
    schematic/ pcb/ simulation/ firmware/ mechanical/ shapes/ manufacturing/
    records/               simulation results, firmware images and imported originals, stored beside projects
    project/               document, migrations, transactions, undo, recovery, revision log, shared commands,
                           templates, repository, store, backup files
    persistence/           storage port; IndexedDB and in-memory drivers
    validation/            rules, engine, worker, service
    education/             lessons and the Learning Engine
    settings/              app settings
    kicad/                 KiCad files in and out: symbols, footprints, whole projects, zip reading. See KICAD.md
    workers/               typed worker messaging
    resources/             device resource manager and job queue
    studio/                studio contract, ids, gateway
    navigation/ services/ ui/
tests/unit/                architecture test
tests/e2e/                 browser tests
tests/kicad/               comparison with the real KiCad, run by scripts/kicad-check.sh
tests/fixtures/            a real Phase 1 project file; never regenerate it
```

## Boundaries

`tests/unit/architecture.test.ts` reads every import and fails if one of these breaks:

1. `shared/` never imports `app/`, `hub/` or a studio.
2. A studio imports only `shared/` and its own files.
3. Only `app/studios.ts` imports studios, and only their `index.ts`.
4. `hub/` never imports `app/`.
5. `shared/validation/` cannot import education or settings.
6. Domain code has no React in it, so it runs in workers and tests.
7. Three.js and React Three Fiber are imported only by the 3D Studio.
8. Only `app/services.ts` starts workers, so nothing bypasses the resource manager.
9. No text in the app calls a design safe or certified.
10. Nothing runs text as code or writes raw HTML.
11. Only the Component Library may edit the library.
12. The code for KiCad projects is reached only through its worker, or on demand when a worker cannot start.

## Decisions

### One project document, split into slices

Every studio reads the same `ProjectDocument`. Each slice (`connectivity`, `pcb`, `firmware` and so on) has one owning module. A studio's manifest lists the slices it may write, and its gateway rejects any other write while the app runs. Studios cooperate through data, not calls to each other.

*Trade-off:* each save writes the whole document. That is simple and atomic. Storing slices separately later would change only the repository.

### Where data is checked

| Boundary | Check | If it fails |
|---|---|---|
| Opening a project | Version, migration, full schema | Not opened. The stored data stays as it is, and can be saved as a raw file. |
| Importing a backup | The same | Refused with the reason. Nothing is stored. |
| Applying an edit | Schema of each changed slice, structural rules, definition versions | Rolled back whole |
| Writing to storage | Full schema, in the same database transaction as the write | Nothing is written. The edit stays on screen with the reason. |

A field this version does not know is refused, not dropped. The first save after a format upgrade keeps the original document as a checkpoint.

### The engineering API

Studios ask, change and listen through `shared/engineering/api.ts`. Commands are plain typed data, compiled into the transactions below. [ENGINEERING_API.md](ENGINEERING_API.md) is the guide. `gateway` remains for data that has no command yet.

### Closing at the wrong moment

IndexedDB cannot finish a write while a page is closing. When the page is hidden or closed with unsaved work, the project is copied to localStorage, which writes at once. The same happens when a save fails or conflicts.

At the next start:

- If the stored project is the one the work was based on, the work is put back and logged as "Recovered after closing".
- If the stored project has moved on, nothing is replaced. The person can open the work as a copy or discard it.
- Work belonging to a tab that is still open is left alone.

Limits: localStorage holds about 5 MB, so a larger project cannot be kept this way. If the browser or phone stops without warning, edits from the last few milliseconds can be lost.

### Transactions

`store.transact({ label, run, writes?, basedOn? })` applies one logical change across any number of slices. Studios reach it through `gateway.transact`, which limits them to their declared slices.

1. `run(tx)` calls `tx.update(slice, change)` as often as it needs. Later steps see earlier ones; the open project does not change.
2. The result is checked: schema, then structural rules (the ones marked `guard` in `validation/rules.ts`), then definition versions.
3. If all pass, the new project replaces the old in one step, becomes one undo step, and is saved as one revision. Otherwise nothing changes and the caller gets a `TransactionFailure` with a code, a message and details.

Points to know:

- Open projects are deeply frozen. Changing one in place throws, which rolls the transaction back.
- Only *new* structural faults block a change, so a damaged project can be repaired step by step.
- `run` is synchronous. For slow work, take `store.stamp()` first and pass it as `basedOn`; the change is refused with `conflict` if the project has moved on.
- Changes that must reach beyond a studio's slices are shared commands in `project/commands.ts`. `mergeProjectNets` moves wires, tracks and probes along with the net. A studio may run a command if it may write the command's `authority` slice.
- Each save adds a `ProjectRevision` saying what changed, exactly (`detail`), when, and which studio asked. The last 200 are kept. This is a log, not a backup. Give `transact` a `detail`; commands write their own.
- `unsavedCount` in the store is the number of changes the database does not have yet, undo and redo included. It falls only when a save lands.
- Undo and redo are in the project panel. History holds 100 steps and lasts until the project is closed, reloaded or restored.
- An edit checks the whole project, so commit when a drag ends, not on every movement.

### Nets are the electrical truth

`connectivity.nets` alone says what is connected. Wires and tracks refer to a net and draw it. The schematic, board and simulator therefore cannot disagree about the circuit. A wire also stores what its ends are joined to, and a guard rule refuses any edit after which a wire and the nets would differ. See [SCHEMATIC_STUDIO.md](SCHEMATIC_STUDIO.md).

### Whole nanometres

All stored lengths are integers in nanometres, so geometry has no rounding drift and matches KiCad's board editor. Conversion to mm or mil happens only on screen.

### Saving and versions

- Edits show at once and save in the background, one save at a time.
- Each save checks a revision number inside the same transaction. A second tab gets a choice, never a silent overwrite.
- A checkpoint is a full copy. Restoring one first checkpoints the current state, so a restore can be undone.
- `formatVersion` guards the file format. Old data goes through `migrations.ts`; data from a newer app is refused.

### Learning is separate from engineering warnings

The Learning Engine decides only whether a *lesson* is open, offered or hidden. `validateProject(doc)` takes no settings, and boundary 5 stops it from importing any. Turning learning off therefore has no path to a warning. Each finding also carries its own explanation, which is part of the diagnostic and always shows. See [ELECTRICAL_RULES.md](ELECTRICAL_RULES.md).

### Workers and WebAssembly

Checks run in a Web Worker and fall back to the main thread, one rule at a time, if workers fail. A terminated worker says nothing, so whoever ends one must also `close` its connection, which settles every call still waiting. `runInWorker` does both. Simulation uses the same messaging. No WebAssembly ships yet: the first sensible use is the circuit solver, behind the `SimulationEngine` port.

### Device resources

`shared/resources/manager.ts` is the one place that decides how much heavy work runs at once. Studios call `resources.run(job, work)` and read `resources.budget()`.

| Concern | Today |
|---|---|
| CPU and worker allocation | Working: a job limit based on core count, and a queue of its own for simulations, one at a time |
| Time | Working: a job can have a limit of time at work. Sleep does not count. Stopped work that does not end loses its place |
| Priority and cancellation | Working: interactive jobs start at once; the rest queue; an `AbortSignal` cancels |
| Background tasks | Working: held while the page is hidden, the battery is low or the device is hot |
| Battery | Read where the browser offers it (Chromium only) |
| Heat | Interface only. Browsers do not report it; a native plugin could. |
| GPU quality | A target (`full`, `reduced`, `paused`). Interface animation and the 3D views follow it. `renderEased` asks a 3D view to draw less while heavy work runs, without starting again |
| The person's choice | Settings → Performance feeds the same manager. The profile is Performance (the former battery saver: one job, background work held), Balanced or High Fidelity. Rendering quality sets the target |
| Memory | Jobs can declare an estimate. Nothing enforces it. A simulation's result has a size limit, checked before it is sent |
| Several tabs | Each tab has its own manager. They do not coordinate. |

Engineering checks run as interactive jobs, so no budget can delay them. The thresholds are starting points and have not been tuned on a phone. WebAssembly cannot be interrupted, so cancelling a simulation will mean terminating its worker.

Budgets, snapshots and the isolation of engines are in [SIMULATION.md](SIMULATION.md). Measuring is in [BENCHMARKING.md](BENCHMARKING.md).

### The workspace

`WorkspaceBar` sits above every project page and studio: name, place, revision, errors and warnings, and a panel with saving, checks, undo, checkpoints and recent activity. All of it is read from the store, the checks and the revision log.

It subscribes by itself, so a save or a new check result redraws the strip and not the studio below. A studio redraws when the design, name or project settings change (`sameForStudio`). A save that only raises the revision does not reach it; for the current revision ask `api.query.project()`.

### What an edit and a save check

Every edit checks each slice it changed, and every save checks the whole project, each time. Nothing is remembered from an earlier check. It is quick because `accepts` in `core/schema.ts` gives only the verdict; `parse` runs for the messages when it says no. A test holds the two to the same verdict on thousands of damaged projects.

A save does not read the stored project back when the revision log proves which revision and format it has. Every write logs its revision in the same transaction. Without that proof it reads the project, as it always did.

`findPin` looks up parts and definitions in an index, kept for each frozen list. An edit makes a new list, and so a new index.

### Reusing check results

`ValidationService` remembers its last report and returns it while every design slice is the same object. Projects are frozen and edits replace slices, so the same object means the same content. A rename or a save costs nothing; any design change runs every rule again.

This is only sound because rules read nothing but design slices. A test watches what the rules read and fails if one looks elsewhere. A project that is not frozen is always checked afresh.

### Settings

One store, one schema. New settings are optional, with defaults in `PREFERENCE_DEFAULTS`, so older saved settings load unchanged. Theme and motion are attributes on the page that CSS follows; changing them redraws nothing in React. Add each new setting to `hub/settingsIndex.ts` so search finds it.

### Layout

Below 64rem wide the main navigation is a bottom bar. On a phone held sideways, and on wide screens, it moves to the side (the `rail` variant in `index.css`), which returns the height to the page.

### When a studio does not load

A failed download and a crash are told apart. Both leave the project, the header and the rest of the app working, and offer another try.

### Routes in the URL hash

`#p-<project>-<studio>` works on any static host and inside Capacitor without server rules, and Back behaves as people expect.

### PWA and Capacitor

`scripts/build-sw.mjs` lists every built file, so the app starts offline after its first visit. The 3D renderer joins that copy the first time a board is opened, and updates bring it along. `app/offline.ts` follows the offline setting: it keeps that copy or removes it, and never touches projects. A new version waits until all tabs close, or until someone taps **Restart into the new version**; then every tab reloads. The build uses relative paths and `capacitor.config.json` points at `dist`. Capacitor packages are not installed until there is a native build to make.

## Adding or building a studio

1. Replace the placeholder in `Studio.tsx`, and give `state.ts` a real store.
2. Change project data with `gateway.update(slice, change)`, or `gateway.transact` when several slices must change together. If a new slice is needed, add it to `writes`; that makes the new coupling visible in review.
3. Put logic another studio will need in `shared/`, as pure functions with tests.
4. Set `status` to `preview`, then `ready`.

## Open decisions

- **Whole-document saves.** Splitting storage by slice would make saves of large boards cheaper but atomic writes harder. Decide with real boards and phone measurements.
- **Net classes when merging.** A merge asks whenever classes differ, even if one is Default. Phase 2 may show that Default should simply give way.
- **Undo after a restart.** History is lost when the app closes; checkpoints cover that today.
- **Library sync.** The library lives on one device. Whether and how it syncs is undecided.
- **STEP conversion.** The port exists. A converter is a large WebAssembly download, so it needs a decision about size and licence.
