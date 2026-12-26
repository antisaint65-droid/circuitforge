# Component library

The library is where CircuitForge keeps parts. A project takes copies of the versions it uses, so nothing done here can change a finished design.

| To | See |
|---|---|
| Use a part from a studio | [For studios](#for-studios) |
| Know what is checked | [Checks](#checks) |
| Know which files work | [Files](#files) |

## A part

One model, `ComponentDefinition`, serves the library, every project and every studio.

```mermaid
flowchart LR
  D["Definition<br/>name, maker, number, category"]
  D --> P["Pins<br/>id · number · type"]
  D --> S["Symbols"]
  D --> K["Packages"]
  D --> R["Ratings"]
  S -- "pin id" --> P
  K --> F["Footprint"]
  K --> M["3D models"]
  F -- "pad number, or a stated mapping" --> P
```

- **A pin's `id` is permanent; its `number` is what the datasheet prints.** Nets and symbols use the id, so correcting a number breaks nothing.
- **Pins reach pads by number.** When a package numbers its pads another way, `packages[].pads` says which. Position is never used.
- **Symbols and footprints are drawings.** What a pin *is* lives in the definition only.
- **Sections.** `pin.unit` is the section of a multi-unit part. Absent means every section shares the pin.
- **A placed part may name a `packageId`.** Without one it uses the first package. Copper checks follow the choice.

## Versions

| Thing | Name | Rule |
|---|---|---|
| Part | `id` and `version` | A published version is never written again. Editing makes the next one. |
| Symbol, footprint | `fp-abc@2` | The version is part of the name, so a part always means exactly one drawing. |
| Draft | `dft…` | Saved as it is edited. Not visible to projects. |

- Publishing checks, in the same database transaction, that nobody else published first. If they did, the draft stays and nothing is overwritten.
- Editing a shape shared by several parts gives it a new version for this part only.
- Built-in parts cannot be edited or deleted. A copy gets a new id.
- Deleting a part removes its versions and whatever only it used. A 3D file stays while any project or checkpoint names it.

A project moves to a newer version only through `definition.update`, after the person sees which pins change. See DATA_MODEL.md.

## Ratings

A rating is numbers, a stored unit without prefix, and one kind of limit:

| Limit | Means |
|---|---|
| `recommended` | Design to this |
| `absolute_maximum` | Damage may begin here |
| `characteristic` | Behaviour under stated conditions |
| `nominal` | The value the part is sold as |

Minimum, typical and maximum are kept apart, and any of them may be absent. Properties are listed in `components/characteristics.ts`; similar names, such as supply and input voltage, are separate on purpose. Filters never let one kind of limit answer for another.

Unknown is stored as unknown: `basis: 'unknown'` and no numbers. Nothing is filled in.

## Sources

Pinouts, names, ratings, body sizes, footprints and 3D models each carry a `provenance`: basis, document, page, who entered it and when, and optionally a `check`.

`trustOf` in `components/provenance.ts` is the only place that decides what the app may call it:

| Shown as | Needs |
|---|---|
| Manufacturer-verified | Manufacturer basis, a named document **and** page, and a named person who compared them in this library |
| Read from the datasheet | The same, but software did the reading |
| Verified, says the file | A check that arrived in an import |
| Manufacturer data, not checked | Attributed to the maker, with no check |
| Third-party, entered by you, estimate, unknown | As named |

Changing a figure or its source removes its check. A part is described by its least certain fact.

**Built-in parts.** Four are generic. NE555, SN74HC00 and CRCW0805 carry figures read by software from the makers' datasheets on 26 December 2026. No person has confirmed them, so none is called verified. Where software could not read a table reliably, the figure is marked unavailable.

## Checks

`library/rules.ts` runs through the same rule engine as project checks. Each finding is an error, a warning or a note, with a reason and a remedy. Errors block publishing and importing.

- **Errors:** missing name or id, missing or repeated pin numbers, a symbol that does not match the pins, a pin with no pad, two pins on one pad, pads that touch or cannot be made, ratings with the wrong unit, sign or order, unsafe links, broken 3D references
- **Warnings:** pinout with no source, manufacturer data with no page, hidden power pins, recommended beyond absolute maximum, numbered pads no pin uses, a package name that disagrees with its footprint
- **Notes:** what is missing, such as a symbol or courtyard

They test whether an entry is complete and agrees with itself. **They cannot tell whether it matches the real part**, and passing says nothing about whether a factory can build it.

## Files

| Format | In | Out | Notes |
|---|---|---|---|
| CircuitForge library `.cflib.json` | Yes | Yes | Everything, 3D files included |
| KiCad symbols `.kicad_sym` | Yes, KiCad 6 or later | Yes | Pins, sections, drawing, fields, derived symbols, stacked pins |
| KiCad footprints `.kicad_mod` | Yes, KiCad 5 or later | Yes | Pads, holes, slots, offsets, margins, outlines |
| KiCad 5 `.lib` | No | No | Save it from a newer KiCad first |
| KiCad projects | From the Projects screen | From the project page | See [KICAD.md](KICAD.md) |

Choose symbols and footprints together and they are joined by name. A name shared by two footprints is left for you to settle.

**Refused, because converting would change copper:** custom and trapezoid pads, copper drawn as graphics, net ties, copper zones, pads on inner layers.

**Imported with a note:** keep-out areas, thermal settings, mask and paste drawings, other layers, the alternate De Morgan drawing, colours, chamfered corners, the names of 3D models.

### How an import works

1. Files are read in a worker that is stopped afterwards. Limits: 25 MB a file, 50 MB together, 500 files.
2. Everything is converted, checked and shown. Nothing is stored yet.
3. What the person chooses is written in one transaction. If it fails, the library is as it was.

An import never replaces or adds a version to a part you have. The same part is recognised; a different part with the same id gets a new one.

Imported text is only ever shown as text. Files are parsed, never run. Fields this version does not know are refused, not dropped.

## 3D models

| Format | Stored | Shown |
|---|---|---|
| GLB | Yes, up to 10 MB | Yes |
| GLTF | Only with its data inside the file | Yes |
| STEP | Yes | No. It holds exact surfaces, not triangles, and needs a converter. |

- The file is stored once, under its SHA-256. The part holds the name, position, turn, scale and accuracy.
- A file is inspected when attached: structure, limits, loops, links to other files. Models that need other files are refused.
- **Nothing loads until someone taps Show in 3D.** The work goes through the resource manager, and reduced rendering draws fewer triangles.
- Compressed models (Draco, meshopt) are stored but not shown.
- `ModelConverter` in `library/model3d.ts` is the port for a STEP converter. None is registered.

The preview is a small check that a body sits on its pads. The 3D Studio will render properly.

## For studios

```ts
await api.library.start();
const { matches } = api.library.search('ne555', { categoryId: 'logic-timing' });
const part = await api.library.bundle(matches[0].id);   // definition, symbols, footprints
api.execute({ type: 'component.add', ...part, packageId: 'd' });

const view = api.query.partView(componentId);
// component, definition, symbols, package, footprint, padsOfPin, models, firmwarePins
```

| Studio | Uses from `partView` |
|---|---|
| Schematic | `symbols`, `definition.pins` |
| 3D, Mechanical | `footprint`, `padsOfPin`, `models`, `package.body` |
| Firmware | `firmwarePins`: every name a pin goes by |
| Test Bench | `definition.characteristics`, `definition.simulationModel` |

Every studio can read the library. Only the Component Library gets `api.libraryEditor`; a test enforces it.

## Storage

In the app's one IndexedDB database, version 3:

| Store | Holds |
|---|---|
| `library` | Published parts and shapes, categories, drafts |
| `library_index` | A summary of each, written in the same transaction, so opening the library loads no whole parts |
| `models` | 3D files |

Starred and recent parts are in the app settings. Library parts are **not** in project backups; export the library for that.

## Limits

- No sync between devices. Export and import do that by hand.
- Another tab's changes appear when the library is opened again.
- Drafts have no undo.
- A footprint imported after its symbol has to be chosen by hand.
- Ratings can depend on a package and on written conditions, not on curves such as derating.
- Outlines are entered as numbers. There is no drawing by hand.
