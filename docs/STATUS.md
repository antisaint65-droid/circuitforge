# Status

Version 0.3.0: Phase 2, the shared engineering core. No studio has been built.

## Works

- **Everything from 0.2.0:** Hub, projects, backups, checkpoints, settings, learning modes, offline start, transactions, net merging, component ownership
- **Models:** all twenty engineering models, with runtime checks
- **Engineering API:** 18 typed commands, queries, ordered events, per-studio permissions
- **Connectivity:** connection checks, unconnected pins, power and ground roles, pin voltage limits, all independent of placement
- **Short detection:** in the circuit, and between tracks, vias and pads
- **Persistence:** recovery after closing at a bad moment, a revision log, migration from formats 1 and 2
- **Checks:** 23 rules

## Built, with no screen yet

Undo and redo, the revision log, simulation results, firmware images, design rules, faults, manufacturing jobs, symbols and footprints, and lesson progress. The API and tests use them; the studios will show them.

## Functional prototype

- Device resource manager: thresholds are untuned
- KiCad: files are read and recognised, not converted

## Not implemented

- All six studios, including any screen for adding parts or drawing wires
- Simulation, firmware building, manufacturing files. The models describe them; nothing produces them.
- Zones, board edge, unrouted nets, AC, current and heating checks. See ELECTRICAL_RULES.md.
- Telling other tabs about changes as they happen
- Native builds, cloud sync

## Verification

**Version 0.2.0 on GitHub (26 December 2026):** real `npm ci`, type-check, Vitest (161 unit, 10 architecture), Vite build and Pages deployment all passed. One of 18 browser tests passed only on a retry. The cause was a real fault: a settings change was lost if the page closed within milliseconds. It is fixed here, and flaky tests now fail CI.

**Version 0.3.0, before its first CI run:**

| Check | Result | How |
|---|---|---|
| Unit and architecture tests | 265 of 265 passed | Bun's Vitest-compatible runner |
| Browser tests | 23 of 23 passed | Playwright in Chrome, on an esbuild bundle |
| The previously flaky test and three like it | 60 of 60 passed, no retries | 15 runs each |
| Type-check | Clean | Stand-in types for React and Zustand |

Two existing tests changed: one browser test expects format 3 instead of 2, and the folder list in one architecture test grew. New cases were added to the rule tests. Nothing was removed or skipped.

## Measured

In the workspace, not on a phone. Median of 9.

| Design | One edit | All checks (in a worker) |
|---|---|---|
| 100 parts, 400 tracks | 2 ms | 3 ms |
| 1,000 parts, 4,000 tracks | 11 ms | 20 ms |
| 5,000 parts, 20,000 tracks | 43 ms | 88 ms |

## Next

1. Get CI green on 0.3.0.
2. Schematic Studio with a small part picker, wires and undo buttons.
3. 3D Studio, then the remaining board checks.
4. KiCad import and export, Test Bench, Firmware, Mechanical.
