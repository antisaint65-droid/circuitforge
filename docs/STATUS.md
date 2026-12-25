# Status

Version 0.2.0: Phase 1 plus the pre-Phase 2 hardening pass. Phase 2 has not started.

"Tested" below means tested with the substitute tools described under Verification.

## Fully implemented and tested

- Hub, projects, backups, checkpoints, settings, learning modes, offline start, multi-tab conflict handling
- Validation on open, import, edit and write; migration from format 1; original kept after an upgrade
- Rescue of a project that will not open
- Atomic multi-slice transactions with rollback, conflict detection and structured errors
- Net-merge rules and reference moving
- Component ownership rules and on-request updates (shared code; no screen)
- Fifteen checks with severity, assessment, affected objects and explanation
- Studio boundaries and write permissions

## Implemented but not fully verified

- Undo and redo: tested in code, offered on no screen
- Production build configuration, output check, CI and deploy workflows: written and reviewed; never run with the real tools
- React and Zustand types: checked against simplified stand-ins

## Functional prototype

- Device resource manager: the queue, priorities and cancellation work; thresholds are untuned, and 3D quality and memory limits have no users yet
- KiCad: files are read, recognised and written back, not converted

## Planned

- All six engineering studios, including any way to add parts, wire or route
- Simulation, firmware build and flashing, KiCad conversion
- Geometric DRC, AC and current checks, and the rest of the list in ELECTRICAL_RULES.md
- Library store and update screen, native builds, cloud sync

## Blocked

| Item | Blocked by |
|---|---|
| Real `npm install`, `package-lock.json`, `vitest`, `vite build` | The workspace this was written in has package downloads switched off, so installation was not attempted there |
| Running GitHub Actions and Pages | No CircuitForge repository exists yet |

Both clear by following BUILD_AND_DEPLOY.md.

## Verification

| Check | Result | How it was run |
|---|---|---|
| Unit tests | 161 of 161 passed | Bun's Vitest-compatible runner, not Vitest |
| Architecture tests | 10 of 10 passed | The same |
| Browser tests | 18 of 18 passed | Playwright in Chrome, under `/circuitforge/`, on an esbuild bundle, not Vite's |
| Type-check | Clean | TypeScript 6.0.3 with stand-in types for React, Zustand, Vite and Vitest |
| Output check | Passed | On the esbuild bundle |
| Deliberate breaks | 12 of 12 caught | Twelve safeguards removed one at a time; each made a test fail |

None of this is evidence that the real build works. That needs the first CI run.

Three existing test files were edited. `project.test.ts`: one test now states that its sample is format 1, because the current format moved to 2. `validation.test.ts`: cases added for new rules. `architecture.test.ts`: the new folder added to a boundary, and two tests added. Nothing was removed or skipped, and the Phase 1 browser tests are unchanged.

## Measured

Time to check and commit one edit, in the workspace (not a phone), median of 12:

| Design | Time |
|---|---|
| 100 parts, 400 tracks | 1.4 ms |
| 1,000 parts, 4,000 tracks | 11 ms |
| 5,000 parts, 20,000 tracks | 56 ms |

## Roadmap

1. Get CI green and the lockfile committed.
2. Schematic Studio with a minimal part picker and undo buttons.
3. 3D Studio, then geometric DRC.
4. KiCad import and export.
5. Test Bench, Firmware, Mechanical.
