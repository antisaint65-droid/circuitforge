# Data model

Models are declared once as runtime schemas in each `shared/*/model.ts`. TypeScript types are inferred from them, and the same schemas check stored and imported files.

```mermaid
erDiagram
  PROJECT ||--o{ COMPONENT_DEFINITION : embeds
  PROJECT ||--o{ COMPONENT_INSTANCE : contains
  COMPONENT_DEFINITION ||--|{ PIN : has
  COMPONENT_INSTANCE }o--|| COMPONENT_DEFINITION : uses
  PROJECT ||--o{ NET : contains
  NET }o--|| NET_CLASS : follows
  NET }o--o| ELECTRICAL_DOMAIN : "belongs to"
  DIFFERENTIAL_PAIR }o--|{ NET : pairs
  NET ||--o{ PIN_REF : connects
  PIN_REF }o--|| COMPONENT_INSTANCE : "points at"
  SCHEMATIC_SYMBOL }o--|| COMPONENT_INSTANCE : draws
  PCB_FOOTPRINT }o--|| COMPONENT_INSTANCE : places
  WIRE }o--|| NET : draws
  TRACK }o--|| NET : realises
  PROBE }o--|| NET : measures
  FIRMWARE_PIN_MAP }o--|| PIN_REF : names
  PROJECT ||--o{ CHECKPOINT : "is copied to"
```

| Slice | Holds | Edited by |
|---|---|---|
| `definitions` | Parts used by this project, with their pins | Schematic, Library |
| `components` | Placed parts: R1, U3 | Schematic. The 3D Studio may add one |
| `connectivity` | Nets, net classes, electrical domains, differential pairs | Schematic |
| `schematic` | Sheets, symbols, wires with their ends, junctions, labels, power signs | Schematic |
| `pcb` | Layers, outline, corners, stackup, colours, rules, footprints, tracks, vias, zones | 3D Studio, Hub project settings. The Schematic Studio may update it with new parts |
| `simulation` | Saved analysis setups and probes, not results | Test Bench |
| `firmware` | Targets, source files, pin map | Firmware |
| `mechanical` | Enclosure, mounting holes | Mechanical. The 3D Studio edits mounting holes |
| `shapes` | Symbols and footprints, with their pads | Schematic, Library |
| `designRules` | Extra limits for a net, class, layer or the board | 3D Studio |
| `faults` | Faults to imagine in a simulation | Test Bench |
| `manufacturing` | Manufacturing jobs | 3D Studio |
| `guardrails` | Manufacturing profile, and how each check is reported | 3D Studio, Hub rules page |

## Names and where they are

`shared/engineering/models.ts` exports every model by its public name, and `MODEL_SCHEMAS` holds the matching runtime checks.

| Model | Stored in | Identity, times and version |
|---|---|---|
| Project | Its own document | id, times, `formatVersion`, `revision` |
| Schematic, PCB | Inside the project | The project's |
| Component, Pin, Net, BoardLayer, Trace, Via, Pad | Inside the project | id. Times come from the revision log. |
| Symbol, Footprint, component definitions | Inside the project | id and `version` |
| DesignRule, Fault, ManufacturingJob | Inside the project | id and times |
| ProjectRevision | `revisions` store | id, time, `schemaVersion` |
| SimulationResult, FirmwareImage, SourceFileRecord | `records` store | id, times, `schemaVersion`, source revision |
| GuardrailDiagnostic | Computed when asked | Stable id, time, `schemaVersion` |
| EducationalProgress | `settings` store | Times, `schemaVersion` |

Small drawing objects such as traces carry no times of their own. A board has thousands, every edit would rewrite them, and the revision log already says what changed when.

`Component` is a placed part and `ComponentDefinition` is the part it uses. Position belongs to `Placement` (board) and to schematic symbols, never to the component or its nets.

Simulation results, firmware images and the originals of an import are **not** in backup files. The first two can be made again from the revision they name.

## Rules worth knowing

- A pin is on at most one net. Use the functions in `connectivity/operations.ts`; validation reports any breach.
- A net's `kind`, voltage, limits and domain may be unstated. Unstated never means zero, safe or compatible.
- Lengths are whole nanometres. Voltages are volts. Times are Unix milliseconds.
- `revision` and `id` belong to the repository; edits to them are ignored.

## Who owns a component definition

- **The library owns published versions.** A published version never changes; any change of content takes a new number. The built-in catalogue is frozen.
- **A project owns copies** of the versions it uses, one per component id. It opens the same whatever happens to the library.
- **Placing a part already in the project keeps the project's version**, even if the library has a newer one. `embedDefinition` reports which version was kept.
- **Updates happen only on request.** `planDefinitionUpdate` lists the affected parts, changed pins and lost connections. `updateProjectDefinition` then applies it as one transaction, moving nets and firmware mappings through a pin map. It refuses to drop a connected pin.
- **Silent edits are refused.** A transaction that changes a copy without a new version number is rolled back.

Component ids and pin ids are permanent. Pin numbers and names may change between versions, and the plan points that out.

Each entry in `specifications` states its `basis`: `manufacturer`, `user` or `estimated`. Manufacturer figures should name a source, and a check warns when one does not. The app cannot confirm that a figure matches its datasheet. A placed part's `value` and `parameters` are always what the designer typed.

The library itself, its versions, sources and files are described in [COMPONENT_LIBRARY.md](COMPONENT_LIBRARY.md).

**Planned:** two versions of the same part in one project, and marking withdrawn versions.

## Changing the format

The current format is 7.

| Version | Change |
|---|---|
| 1 | Phase 1 |
| 2 | Net kind, voltage limits, domains, differential pairs; definition versions and specifications. Old nets become `unspecified`; nothing is guessed. |
| 3 | Shapes, extra design rules, faults, manufacturing jobs. All start empty. |
| 4 | Library parts: packages, ratings, sources, drawings, 3D models. Every new field is optional, so nothing in the project changes. |
| 5 | Boards: corners, thicknesses, colours. All optional. |
| 6 | Schematics: wire ends, junctions, power signs, no-connect marks, bus lines, sheets inside sheets, connections on a sheet's block. Nets: whether the app made up the name. Boards: what the last update from the schematic saw. Parts: not for the board. All optional. |
| 7 | A `guardrails` section: the manufacturing profile and changed severities. It starts empty. Nets: expected current. Domains: voltage and limits. Design rules: more kinds. All optional. |

Raise `PROJECT_FORMAT_VERSION`, then add a step to `project/migrations.ts` that turns the old version into the new one, with a test. A new optional field needs the bump too, because older apps refuse fields they do not know.

## Storage

IndexedDB database `circuitforge`, version 3:

| Store | Key | Value |
|---|---|---|
| `projects` | project id | Whole document |
| `summaries` | project id | What lists show |
| `checkpoints` | checkpoint id | Label, time and a full document |
| `settings` | `app`, `education-progress` | App settings; lessons read on this device |
| `revisions` | project id / revision | What each save changed |
| `records` | project id / kind / id | Simulation results, firmware images, originals of an import |
| `library`, `library_index`, `models` | See COMPONENT_LIBRARY.md | The component library |

localStorage briefly holds unsaved work and settings; see ARCHITECTURE.md.
