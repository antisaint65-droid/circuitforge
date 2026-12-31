# Electrical rules and their limits

**CircuitForge does not certify anything.** Its checks catch some mistakes. A project with no findings has not been shown to be safe, correct or ready to build. High voltage, mains, batteries, medical, automotive and other hazardous work needs review by a qualified person against the standards that apply.

The list of checks, what a finding contains and which ones are always on are in [GUARDRAILS.md](GUARDRAILS.md). This page is about what the electrical ones assume.

## Voltage

### About `hazardous-voltage`

It flags a net above 60 V DC, a figure borrowed from the steady DC limit for energy class ES1 in IEC 62368-1. If no voltage is stated, it looks at the net's limits instead. It is a prompt to review, nothing more, and it cannot be muted:

- It believes the voltage you enter. It calculates nothing.
- It has no AC rule. AC is dangerous at lower values than DC, so a net entered as 48 V AC is **not** flagged. What a check for it needs is in [AC_VOLTAGE.md](AC_VOLTAGE.md).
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

- Copper areas are compared by outline only.
- Pads of the same part are checked for touching only, not for spacing. An unconnected pad that touches another pad of its own part is taken for one piece of metal.
- A gap within 0.0005 mm of its limit counts as met, as in KiCad.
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

## Ratings

`over-absolute-maximum` and `outside-recommended` compare the project with the figures the Component Library holds for a part.

- Absolute maximum and recommended figures are never swapped. A part with only one of them is judged by that one.
- A missing figure, or one marked not available, gives `rating-not-available`. It never counts as zero or as fine.
- A figure that is an estimate, or whose source is unknown, makes the finding a recommendation. The message names the source.
- What is compared: supply voltage; voltage across capacitors, resistors and reversed diodes; power in a resistor between two stated voltages; current through an LED with one series resistor and a recorded forward voltage; and the expected current you enter for a net against connectors, inductors, fuses, switches and regulators.
- Where a part has several figures for different conditions, the message gives the most generous one that is still passed.

## Good practice

These go by pin types and names, and are recommendations. They can be wrong for your circuit.

| Check | Leaves out |
|---|---|
| `led-without-resistor` | LEDs that reach a transistor, a driver or a connector |
| `missing-pull-up` | Outputs with an LED, relay or other load; single transistors. A signal that goes to a connector gets a note only |
| `missing-decoupling` | How many, what value, and how close |
| `suspicious-pin` | Pins with a stated role, which have checks of their own |
| `logic-level-mismatch` | Pins that state the voltage they accept |
| `isolation-bridged` | Nothing. Optocouplers and transformers are listed too |

## Planned, not implemented

- AC and peak voltage, tolerances, and voltages derived from regulators
- Real currents, heating and voltage drop
- Creepage and clearance by voltage
- Pair matching, impedance and other high-speed rules
- Checking pin roles and voltage ranges during a merge (the checks report them afterwards)
- Net ties that join two grounds at one point without merging them
