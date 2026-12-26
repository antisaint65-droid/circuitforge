# Schematic Studio

Draws the circuit every other studio works from. The Test Bench, Firmware and Mechanical studios are still placeholders.

## What a wire means

`connectivity.nets` alone says what is connected. A wire is a drawing of part of a net, and it stores **what each of its ends is joined to**: a pin, a junction, a label, a power sign, or a sheet's connection. It never works this out from where it is drawn.

- Two wires that cross, touch or lie on top of each other are not joined. Nor is a pin dropped onto another pin.
- To join a wire part-way along, end a new wire on it. That makes a junction.
- One name is one net, on every sheet.

`drawingFaults` in `shared/schematic/graph.ts` compares every wire end with the nets. It is a guard rule, so no edit from any studio can leave a wire that says something else.

### Joining and parting

`wire.add` makes or joins nets. Two nets with names of their own are only joined after the person says so and picks the name. Power never joins ground.

Deleting a wire parts whatever it alone held together. The side with a label or power sign keeps the net; with no name, the larger side does. A pin left alone is freed. Wires that met at a deleted part's pin stay joined to each other.

A test applies hundreds of random edits, and after each one compares the nets with what the drawing joins.

### Connections that were never drawn

Projects from before 0.7.0, netlists, and parts taken off the drawing have connections with no wire. They all still count. The studio lists them as not drawn, and shows the net's name at each such pin.

## Using it

One finger slides the paper, or moves what is selected. Two fingers zoom. Below the drawing, the page scrolls as usual. Every edit is also in the tabs, so nothing needs a precise tap, and arrow keys, `+`, `-`, `R`, `Delete` and `Escape` work on the sheet.

| Tab | For |
|---|---|
| Inspect | Reference, value, footprint and pins of what is selected |
| Parts | What is not drawn yet, what is, and the library |
| Sheets | Sheets, and sheets inside sheets |
| Nets | Names, types and voltages |
| Board | What the board has yet to catch up with |
| Checks | Findings from the shared rules |

A sheet inside another shows as a block. A label inside it that is marked for the block shows there as a connection.

## Updating the board

The board reads the project's own parts and nets, so nets are never out of step. What needs a person is new parts, and copper that no longer fits. `compareBoard` in `shared/pcb/annotation.ts` lists:

- parts to place, and parts and nets added, removed or changed since the last update
- **conflicts:** a part with no footprint, a locked part whose footprint changed, copper that touches a pad of another net or belongs to an empty net

`board.sync` applies it as one undo step. Each conflict must be accepted by its own id, so one that appeared after the person looked is not waved through. Accepting is not solving: stray copper stays on the board, and on the list, until it is removed.

A part marked **Not for the board**, such as a screw or a cable, is in the circuit and never asked about.

A board that was never updated this way has no earlier state to compare with, and the studio says so.

**Board to schematic is not built.** `BackAnnotation` and `ReverseAnnotation` in the same file fix its shape. The implementation refuses instead of answering "nothing to do".

## Not here yet

Drawing buses, copying and pasting, text and drawn notes, and moving a wire's corners by hand. Checks beyond the shared rules belong to the Guardrail Engine.
