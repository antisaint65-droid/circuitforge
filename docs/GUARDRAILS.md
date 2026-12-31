# Guardrails

One set of checks for the whole app. The Hub, the Schematic Studio and the 3D Studio show the same answer, and any later studio gets it from `useChecks` or `query.diagnostics()`.

**CircuitForge does not certify anything.** A project with no findings has not been shown to be safe, correct or ready to build. What the electrical checks assume is in [ELECTRICAL_RULES.md](ELECTRICAL_RULES.md).

## A finding

| Field | Says |
|---|---|
| `severity` | `error`, `warning` or `info` (shown as Note) |
| `assessment` | How far to trust it |
| `message` | What is wrong, with the figures |
| `why`, `remedy` | Why it matters, and what to do |
| `explanation` | What the check looks at, and where it stops |
| `affects` | The parts and nets it touches |
| `places` | A spot on a sheet and on the board, where they exist |

| Assessment | Shown as | Means |
|---|---|---|
| `definite` | Verified | Follows directly from the project |
| `heuristic` | Recommendation | Usual practice or an estimate. It can be wrong |
| `unverified` | Can't verify | Something is missing, so nothing was judged |

One rule can report cases of different weight. Two parts with stated sizes that overlap are a verified error. If one size was estimated from its pads, the finding is a recommendation.

**Show on sheet** and **Show on board** open the studio at the spot and ring it.

## What cannot be switched off

- **Learning settings** never reach the checks. `validateProject` takes a project and nothing else, and an architecture test keeps `shared/validation` from importing settings or education.
- **Locked checks** guard against shorts, damaged project data, hazardous voltage and absolute maximum ratings. The command refuses to change them, and the engine ignores a file that says otherwise.
- **Muted checks** still run. Every list says how many are muted and how many findings they hide. A manufacturing job says so too.
- A check that crashes is listed.

Findings never block an edit. Only damaged project data does.

## Settings for a project

They are in the project's `guardrails` section, under **Rules and limits**.

- **Manufacturing profile.** None until one is chosen. The two from OSH Park hold the figures its pages gave on 26 December 2026, with links. The project keeps its own copy, and the app says so if that copy differs from what it read. A custom profile holds your own figures.
- **Your own rules** for the board, a net class, a net or a layer.
- **Voltage domains** with a supply voltage, limits, and whether they are isolated.
- **Severity** of each check that is not locked.

The strictest limit always applies. Nothing can loosen another limit.

### OSH Park's figures

| | 2 layers | 4 layers |
|---|---|---|
| Track and gap | 6 mil | 5 mil |
| Drilled hole | 10 mil | 10 mil |
| Via size | 20 mil | 18 mil |
| Copper ring | 5 mil | 4 mil |
| Gap to edge | 15 mil | 15 mil |
| Gap between holes | 5 mil | 5 mil |
| Copper to bare hole | 5 mil | 5 mil |

Sources: [2 layers](https://docs.oshpark.com/services/two-layer/), [4 layers](https://docs.oshpark.com/services/four-layer), [KiCad rules](https://docs.oshpark.com/design-tools/kicad/kicad-design-rules/). The gap between holes is a recommendation there, not a hard limit. To update them, edit `shared/pcb/profiles.ts` and its date.

## When they run

Every edit starts them in the worker, as interactive work that no battery setting holds back.

1. The quick checks answer first. The last known board findings stay beside them, marked as still being checked.
2. The checks of the board's geometry follow.
3. A newer edit ends the run, worker included. Edits that come within 80 ms of each other share one run.

An answer that a command waits for is always seen through.

### One worker, one job at a time

A worker cannot be interrupted, so stopping a run means ending its worker. Runs therefore take turns: the worker never holds two, and ending it cannot lose another. The next run gets a new worker. A run stops when nobody watches or waits for it any more, and nothing it says afterwards is passed on.

| When | Then |
|---|---|
| A worker fails | A new one gets the job, once |
| The second fails too | The checks run on the page, one at a time, and the page can draw and answer touches in between |
| A worker shows no sign of life for 30 s, and the next for 90 s | The run is given up. The list says which checks did not finish, and `query.diagnostics()` returns `checks-incomplete` |

A worker reports after every check, so that limit is for one silent check and not for the size of a project. There is no limit on size.

### How fast

`tests/e2e/load.spec.ts` measures a made-up board with 16-pad chips. **These figures are from desktop Chrome in a cloud computer, with its page slowed down four times. Nobody has measured a real phone.** The worker is not slowed down, so checks will take longer on a phone than shown here.

| Chips | Tracks | One edit: first findings | All findings | Longest block of the page | Longest block with no worker |
|---|---|---|---|---|---|
| 100 | 1,280 | 0.05 s | 0.13 s | under 0.05 s | 0.07 s |
| 400 | 5,360 | 0.13 s | 0.4 s | 0.1 s | 0.2 s |
| 1,600 | 21,920 | 0.7 s | 1.4 s | 0.6 s | 0.6 s |

Those are for 0.8.0, and the edit was an Undo. An ordinary edit goes through more safeguards. For 0.8.1 see [STATUS.md](STATUS.md#performance-debt).

The time grows in step with the board. On the largest one the block is the edit itself: checking, saving and copying the project. That is tracked as [performance debt](STATUS.md#performance-debt). Dragging a part asks for no checks until it is let go.

## The checks

### Board

| Check | Finds | Usually | Always on |
|---|---|---|---|
| `track-too-narrow` | Track too narrow | Error, verified |  |
| `via-drill-too-small` | Via hole too small | Error, verified |  |
| `copper-short` | Copper of two nets touches | Error, verified | Yes |
| `copper-clearance` | Copper too close | Error, verified |  |
| `copper-not-checked` | Copper that was not checked | Note, can’t verify |  |
| `no-board-outline` | No board shape yet | Note, can’t verify |  |
| `via-too-small` | Via too small | Error, verified |  |
| `hole-too-small` | Hole too small | Error, verified |  |
| `annular-ring` | Copper ring too thin | Error, verified |  |
| `holes-too-close` | Holes too close together | Error, verified |  |
| `copper-near-hole` | Copper too close to a bare hole | Error, verified |  |
| `copper-near-edge` | Copper too close to the board edge | Error, verified |  |
| `part-off-board` | Part off the board | Error, verified |  |
| `parts-overlap` | Parts overlap | Error, verified |  |
| `zones-overlap` | Copper areas overlap | Warning, verified |  |
| `zone-crosses-edge` | Copper area crosses the edge | Note, verified |  |
| `outside-profile` | Board does not suit the profile | Error, verified |  |
| `not-routed` | Connections with no copper yet | Note, verified |  |
| `joined-by-area` | Connections that depend on a copper area | Note, can’t verify |  |
| `track-current` | Track may be too narrow for its current | Warning, recommendation |  |

### Electrical

| Check | Finds | Usually | Always on |
|---|---|---|---|
| `output-conflict` | Two outputs on one net | Error, verified |  |
| `unpowered-input` | Nothing supplies this net | Warning, verified |  |
| `unconnected-pin` | Pin not connected | Warning, verified |  |
| `power-ground-short` | Power shorted to ground | Error, verified | Yes |
| `shorted-part` | Part with all pins joined | Warning, verified |  |
| `pin-voltage-exceeded` | Voltage outside a pin’s limits | Error, verified | Yes |
| `voltage-outside-limits` | Voltage outside the net’s limits | Error, verified |  |
| `over-absolute-maximum` | Beyond a part’s absolute maximum | Error, verified | Yes |
| `outside-recommended` | Outside a part’s recommended range | Warning, verified |  |
| `rating-not-available` | Rating not on record | Note, can’t verify |  |
| `supply-pin-open` | Supply pin not connected | Error, verified |  |
| `undriven-input` | Input with nothing driving it | Warning, verified |  |
| `voltage-outside-domain` | Voltage does not suit its domain | Error, verified |  |
| `isolation-bridged` | Part joins isolated domains | Warning, recommendation |  |
| `logic-level-mismatch` | Different logic voltages | Warning, recommendation |  |
| `reversed-polarity` | Part is the wrong way round | Error, verified |  |
| `led-without-resistor` | LED with nothing limiting its current | Warning, recommendation |  |
| `missing-pull-up` | Pull-up resistor may be missing | Warning, recommendation |  |
| `missing-decoupling` | No capacitor on a chip’s supply | Warning, recommendation |  |
| `suspicious-pin` | Pin looks wrongly connected | Warning, recommendation |  |

### Safety

| Check | Finds | Usually | Always on |
|---|---|---|---|
| `hazardous-voltage` | Hazardous voltage | Warning, recommendation | Yes |
| `voltage-not-stated` | Supply with no stated voltage | Note, can’t verify |  |

### Project data

| Check | Finds | Usually | Always on |
|---|---|---|---|
| `missing-definition` | Part details missing | Error, verified | Yes, and it stops the edit |
| `duplicate-id` | Two objects share an id | Error, verified | Yes, and it stops the edit |
| `duplicate-reference` | Two parts share a name | Error, verified | Yes |
| `dangling-pin` | Connection to a missing pin | Error, verified | Yes, and it stops the edit |
| `pin-on-two-nets` | Pin on two nets | Error, verified | Yes, and it stops the edit |
| `broken-link` | Link to something missing | Error, verified | Yes, and it stops the edit |
| `pin-without-pad` | Pin with no pad | Warning, verified |  |
| `unsourced-specification` | Figure with no source | Warning, verified |  |

## What is not checked

- **The fill of copper areas.** Only outlines are compared. Gaps, thin necks and loose islands inside them wait for the fill to be worked out, planned for Phase 10. A connection that only a copper area completes is counted by `joined-by-area` and never as joined. The 3D Studio can show these as dashed blue lines.
- **Cut-outs** inside the board, blind and buried vias, silkscreen, solder mask, paste and text.
- **Heights.** A low part under a tall one counts as an overlap.
- **Spacing inside one footprint.** That is the footprint's own business.
- **Current and heat**, beyond the current you enter, Ohm's law across stated voltages, and a rough IPC-2221 figure for tracks.
- **Voltage-dependent spacing** (creepage and clearance), surges and stored energy.
- **AC.** Nothing here screens it. What that needs is in [AC_VOLTAGE.md](AC_VOLTAGE.md), a high-priority requirement and a prerequisite for Phase 8.
- **Pin functions** beyond their type, role and name. Microcontroller pins belong to the Firmware Studio.

## Held against KiCad

The manual CI run has KiCad 8, 9 and 10 check the same boards, with the same limits. Two findings count as the same only when all of this is so:

- KiCad's check looks for the same fault.
- It is about exactly the same objects. A fault between a track and a pad is not matched by one between that track and another pad.
- The measured figures agree to 0.011 mm, where both give one.
- Neither has been matched already.

`tests/kicad/match.ts` does this, and has tests of its own. The run fails on anything that only one of them finds, except:

| Only KiCad | Why |
|---|---|
| Copper near a bare hole, as an edge fault | Here it is `copper-near-hole` |
| Pads of one footprint, or a hole and its own footprint's copper | Left to the footprint |
| Copper of another net near a plated hole | **Not supported here** |
| Courtyards of parts that are not fitted | They take up no room here |

| Only this app | Why |
|---|---|
| Bodies that overlap, and courtyards not drawn as one closed shape | KiCad compares closed courtyards only |
| Bare holes that run into each other | KiCad does not compare them |

Three more differences:

- KiCad can measure to a stretch of the edge that is not the nearest. Its figure may then be larger than the one here, never smaller.
- KiCad 8 calls it a clearance of zero when a net touches a pad that has none. Later versions call it a short, as this app does.
- KiCad stops listing one kind of fault at 199 or 499. Beyond that, what only this app finds is not judged.

**Not compared at all:** anything that needs the fill of copper areas, overlapping areas, the spacing of differential pairs, solder mask, print, loose ends, holes inside courtyards, and how footprints and libraries are made. The list is in `compare.test.ts`. A kind of fault that is not on it fails the run.

## Adding a check

Add it to `boardRules.ts`, `circuitRules.ts` or `ratingRules.ts` in `shared/validation`, with a title, reason and remedy. Add a pair to `tests/fixtures/circuits.ts`: one design with the fault, and the same one put right. The tests fail without both. Mark it `heavy` if it measures geometry, and `locked` only if muting it could hurt someone.
