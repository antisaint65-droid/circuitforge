# Electrical rules and their limits

**CircuitForge does not certify anything.** Its checks catch some mistakes. A project with no findings has not been shown to be safe, correct or ready to build. High voltage, mains, batteries, medical, automotive and other hazardous work needs review by a qualified person against the standards that apply.

## Reading a finding

Every finding carries a rule id, severity, assessment, message, explanation and the objects affected. All of it shows in every learning mode; only the extra lesson can be turned off.

| Severity | Meaning |
|---|---|
| Error | Breaks a rule. Should not be built as it is. |
| Warning | Probably a mistake, or a hazard someone must review. |
| Note | Unfinished, or something the checks could not judge. |

| Assessment | Meaning |
|---|---|
| Definite | Follows directly from the project data. |
| Heuristic (shown as "Screening estimate") | May be a false alarm. Its absence proves nothing. |

The report has no "passed" or "safe" field, and the app always shows a note about what the checks cannot do. A rule that crashes is listed, so a gap never looks like a clean result.

## Current rules

| Rule | Severity | Stops an edit? |
|---|---|---|
| `missing-definition`, `duplicate-id`, `dangling-pin`, `pin-on-two-nets`, `broken-link` | Error | Yes |
| `duplicate-reference` | Error | No |
| `output-conflict`, `power-ground-short`, `voltage-outside-limits`, `pin-voltage-exceeded` | Error | No |
| `copper-short`, `copper-clearance`, `track-too-narrow`, `via-drill-too-small` | Error | No |
| `unpowered-input`, `unconnected-pin`, `shorted-part`, `pin-without-pad`, `unsourced-specification` | Warning | No |
| `hazardous-voltage` (heuristic) | Warning | No |
| `no-board-outline`, `voltage-not-stated`, `copper-not-checked` | Note | No |

### About `hazardous-voltage`

It flags a net above 60 V DC, a figure borrowed from the steady DC limit for energy class ES1 in IEC 62368-1. If no voltage is stated, it looks at the net's limits instead. It is a prompt to review, nothing more:

- It believes the voltage you enter. It calculates nothing.
- It has no AC rule. AC is dangerous at lower values than DC, so a net entered as 48 V AC is **not** flagged.
- It ignores current, stored energy, faults, surges, moisture, heat and fire.
- It does not check creepage, clearance, insulation or enclosures.
- A net with no voltage, limits or kind is not flagged and gets no note. All nets from Phase 1 projects start with no kind.

## Connections and shorts

Only nets connect pins. Position never does: parts that touch or overlap, on the schematic or the board, are not connected.

`pin.connect` refuses a missing or no-connect pin, and power to ground. It asks before moving a pin off another net, adding a second driver, or exceeding a pin's stated voltage range.

Shorts are looked for in two ways:

- **In the circuit:** power and ground on one net, using stated roles, and parts with every pin on one net.
- **In the copper:** tracks, vias and pads of different nets that touch or are too close on a shared layer.

Limits of the copper checks:

- Zones, the board edge, holes and silkscreen are not checked. Zones and parts without a footprint shape are listed as not checked.
- They do not check that a net's copper is complete. A net with no tracks at all raises nothing yet.
- Pads of the same part are checked for touching only, not for spacing.
- Limits are fixed distances. They are not derived from voltage.

A pin's `role` and `voltageRange` are used only when stated. Phase 1 and 0.2 projects have none, so the power-to-ground check sees only net kinds there.

## Merging nets

`mergeNets` never assumes that connected means compatible. It returns every reason at once, and a refusal changes nothing.

| Situation | Result |
|---|---|
| Power with ground | Refused |
| Two different stated voltages, including 0 V | Refused |
| Voltage limits that do not overlap | Refused |
| A stated voltage outside the merged limits | Refused |
| Both halves of one differential pair, or members of two pairs | Refused |
| Different net classes | Needs a decision: which class to keep. Limits that get looser are named. |
| Different electrical domains | Needs a decision. Bridging an isolation barrier is called out. |
| Overlapping voltage limits | Allowed; the overlap is kept and reported |
| Only one net states a kind, voltage, limits, domain or pair | Allowed; the merged net takes it and reports it |
| Signal with power or ground | Allowed; the net becomes power or ground and reports it |

Approval cannot override a refusal. If a stated voltage is wrong, correct it first; that is a separate, visible, undoable edit.

The merged net keeps the surviving net's id and name. `mergeProjectNets` also moves wires, labels, tracks, vias, zones and probes.

## Planned, not implemented

- AC and peak voltage, tolerances, and voltages derived from regulators
- Current, power, track heating and voltage drop
- Creepage and clearance by voltage, and spacing between domains
- Logic-level compatibility and pull-up checks
- Pair matching, impedance and other high-speed rules
- Checking pin roles and voltage ranges during a merge (the checks report them afterwards)
- Unrouted connections, zones and board-edge clearance
- Net ties that join two grounds at one point without merging them
