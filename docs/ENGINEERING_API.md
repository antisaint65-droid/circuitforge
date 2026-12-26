# Engineering API

How studios read and change a project. A studio receives `api` in its props, already limited to what its manifest may change. It never sees the store, the database or another studio.

| To | Use |
|---|---|
| Ask | `api.query` |
| Change | `api.execute`, `api.executeAll` |
| Listen | `api.events` |
| Undo | `api.undo()`, `api.redo()` |
| Store results and firmware | `api.records` |
| Find parts | `api.library`, see [COMPONENT_LIBRARY.md](COMPONENT_LIBRARY.md) |

Import model types from `@/shared/engineering/models`.

## Example: an LED circuit

This runs as a test in `src/shared/engineering/api.test.ts`.

```ts
const parts = api.executeAll('Add LED circuit', [
  { type: 'component.add', definition: POWER, value: '5 V DC' },
  { type: 'component.add', definition: RESISTOR, value: '330 Ω' },
  { type: 'component.add', definition: LED, value: 'Red' },
  { type: 'net.create', name: '+5V', kind: 'power', nominalVoltage: 5 },
  { type: 'net.create', name: 'LED_A', kind: 'signal' },
  { type: 'net.create', name: 'GND', kind: 'ground', nominalVoltage: 0 },
]);
if (!parts.ok) return show(parts.error.message);
const [j1, r1, d1, supply, middle, ground] = parts.value.reports.map((r) => r.createdId!);

api.executeAll('Wire LED circuit', [
  { type: 'pin.connect', netId: supply, pin: { componentId: j1, pinId: 'p1' } },
  { type: 'pin.connect', netId: supply, pin: { componentId: r1, pinId: 'p1' } },
  { type: 'pin.connect', netId: middle, pin: { componentId: r1, pinId: 'p2' } },
  { type: 'pin.connect', netId: middle, pin: { componentId: d1, pinId: 'p2' } },
  { type: 'pin.connect', netId: ground, pin: { componentId: d1, pinId: 'p1' } },
  { type: 'pin.connect', netId: ground, pin: { componentId: j1, pinId: 'p2' } },
]);
```

## Changing

`execute` runs one command. `executeAll` runs several as one change with one undo step; later commands see earlier ones, and if any fails, none apply.

Both return at once. On success you get `changed` (the slices touched), `createdId`, `notices` (tell the person) and `diagnostics`. The save happens in the background.

On failure the project is exactly as it was, and `error` holds:

| Field | Meaning |
|---|---|
| `code` | `no_project`, `conflict`, `not_permitted`, `aborted` (the command said no), `invalid` (the result would be unsound), `crashed` (a bug) |
| `message` | Plain words, fit to show |
| `details` | More lines, if any |
| `index` | Which command in a batch |
| `diagnostics` | Structured reasons, for connections and merges |

### Commands

| Command | Needs write access to |
|---|---|
| `component.add`, `component.update`, `component.remove` | `components` |
| `definition.update`, `definition.add`, `definition.remove` | `definitions` |
| `net.create`, `net.update`, `net.remove`, `net.merge` | `connectivity` |
| `pin.connect`, `pin.disconnect`, `domain.create`, `domain.update`, `domain.remove` | `connectivity` |
| `wire.add`, `label.add`, `power.add`, `no_connect.add`, `drawing.remove` | `connectivity` |
| `symbol.place`, `symbol.remove`, `symbol.turn`, `drawing.move`, `sheet.add`, `sheet.update`, `sheet.remove` | `schematic` |
| `footprint.add`, `symbol.add` | `shapes` |
| `placement.add`, `placement.update`, `placement.remove`, `board.update`, `board.sync` | `pcb` |
| `mounting_hole.add`, `mounting_hole.update`, `mounting_hole.remove` | `mechanical` |
| `design_rule.create`, `design_rule.update`, `design_rule.remove` | `designRules` |
| `guardrails.profile`, `guardrails.severity` | `guardrails` |
| `fault.create`, `fault.remove` | `faults` |
| `manufacturing_job.create` | `manufacturing` |

A manifest can also name single `commands` outside the slices it writes. The 3D Studio may add a part, but not rename, rewire or delete one. The Schematic Studio may run `board.sync` and nothing else on the board.

Payloads are in `CommandPayloads` in `engineering/commands.ts`; the compiler checks them.

A command may repair other slices so nothing is left dangling. `component.remove` also removes the part's symbols, footprint, connections, test faults and firmware pin names.

### When a command needs a decision

```ts
const pin = { componentId: u1, pinId: 'out' };
const result = api.execute({ type: 'pin.connect', netId, pin });
if (!result.ok) {
  const questions = result.error.diagnostics.filter((d) => d.level === 'needs_decision');
  // Ask the person, showing each message. Then, only for what they agreed to:
  api.execute({ type: 'pin.connect', netId, pin, approve: ['move'] });
}
```

`pin.connect` takes `approve`: `move`, `second_driver`, `voltage`. `wire.add`, `label.add` and `power.add` take those, `merge` with `keep` (the net whose name stays), and the same `resolution` as below. `net.merge` takes `resolution`: `{ netClass: 'into' }`, `{ domain: 'from' }`. A `blocking` diagnostic cannot be approved. Never approve on the person's behalf.

### Work prepared in the background

```ts
const basedOn = api.stamp()!;
const commands = await planInWorker(api.query.project());
const result = api.executeAll('Auto-place', commands, { basedOn });
// error.code is 'conflict' if anything changed meanwhile. Plan again.
```

## Asking

`project()`, `component(id)`, `componentByReference('R1')`, `definitionOf(componentId)`, `partView(componentId)`, `pin(ref)`, `net(id)`, `netByName('GND')`, `netOfPin(ref)`, `connectedPins(ref)`, `unconnectedPins()`, `netlist()` answer at once. `diagnostics()` and `revisions()` return promises.

Answers are live, frozen data. Changing one throws. With no project open they are null or empty.

`connectedPins` follows nets only. Where parts sit makes no difference.

## Listening

```ts
const stop = api.events.on('project.changed', ({ slices, source }) => {
  if (source !== 'board3d' && slices.includes('connectivity')) redrawRatsnest();
});
// Call stop() when the studio closes.
```

| Event | When |
|---|---|
| `project.opened` | A project was opened, or `replaced` by a restore or reload |
| `project.closed` | It was closed or deleted |
| `project.changed` | Once per edit, undo or redo, with `slices`, `label`, `source`, `origin` |
| `project.saved` | The database has it. Quick edits may share one save. |
| `project.save_failed` | `conflict` or `failed`, with a message |

`detail` on a change names what was affected, such as "R1, 330 Ω, Resistor". The revision log shows it.

Listeners run after the change is in place, one event at a time and in order. A listener may send commands; their events wait their turn. A listener that throws does not stop the others. Refused changes and changes with no effect send nothing.

Events cover this tab only. Another tab's changes are noticed when this one next saves.

In React, the `project` prop already updates by itself. Use events for things outside React, such as a 3D scene.

## Simulation results and firmware

```ts
const saved = await api.records.add('simulation_result', {
  projectId, projectRevision, setupId, engineId, engineVersion, faultIds: [], warnings: [],
  axis: { name: 'time', unit: 's', values: times },
  traces: [{ probeId, unit: 'V', values: volts }],
});
const { records, unreadable } = await api.records.list(projectId, 'simulation_result');
```

If `projectRevision` is older than the project's, say the result is out of date.

## Adding a command

1. Add its payload to `CommandPayloads` and its handler to `COMMANDS` in `engineering/commands.ts`.
2. Choose `authority`: the slice whose owner should be allowed to run it.
3. Change data only with `tx.update`. Refuse with `tx.abort('Plain reason.')`.
4. Repair every reference the change would break, and add a notice for anything removed.
5. Set `report.detail` to name what changed. It is what people read in the revision log.
6. Test success, refusal, undo and the logged detail.
