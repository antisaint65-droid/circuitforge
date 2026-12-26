import type { ComponentDefinition, ComponentInstance } from '../components/model';
import { footprintRefOf, packageOf, padNumbersOf, pinsByPad } from '../components/packages';
import type { Point } from '../core/geometry';
import { err, ok, type Result } from '../core/result';
import { mm } from '../core/units';
import { boxOf, cutOutline, stackupOf } from '../pcb/board';
import { limitFor } from '../pcb/designRules';
import { countCopperLayers } from '../pcb/model';
import { LIMIT_WORDS, type LimitKind } from '../pcb/profiles';
import type { ProjectDocument } from '../project/model';
import { pinSpots, sheetIndex, SHEET_GRID, symbolFor } from '../schematic/geometry';
import { itemKey, pinKey, wireIslands } from '../schematic/graph';
import type { PlacedSymbol, SchematicSheet } from '../schematic/model';
import type { SymbolShape } from '../shapes/model';
import { busMembers } from './buses';
import { a, collector, exportFootprint, font, footprintBody, kicadFootprintName, mmOf, node, type Note, stroke, writeSymbol, xy } from './export';
import { type KicadImport, OLDEST, readKicadProject } from './projectImport';
import { Atom, type SExpr, writeSExpr } from './sexpr';
import { type ConversionNote, tagOf, textOf } from './tree';

/**
 * Writes a project as KiCad 8 files. KiCad joins things by where they are
 * drawn, so a drawing that is right here could read differently there. Every
 * export is therefore read back by this app's own importer and its nets are
 * compared, pin by pin, before anyone is given the files.
 */
export interface KicadExport {
  /** Safe to put in a zip as they are. */
  files: { path: string; text: string }[];
  notes: ConversionNote[];
}
const SCHEMATIC_VERSION = 20231120;
const BOARD_VERSION = 20240108;
const GENERATOR = [node('generator', 'circuitforge'), node('generator_version', '8.0')];

/** A well-formed id that is the same each time the same thing is written. */
export function uuidFor(text: string): string {
  let hex = '';
  for (let part = 0; part < 4; part++) {
    let h = 0x811c9dc5 ^ (part * 0x9e3779b1);
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    hex += ((h ^ (h >>> 13)) >>> 0).toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
const uuid = (text: string) => node('uuid', uuidFor(text));
/** One item to a line, so that the files can be compared. */
const fileText = (root: SExpr[]): string => `(${writeSExpr(root[0]!)}\n${root.slice(1).map((e) => `  ${writeSExpr(e)}`).join('\n')}\n)\n`;
const safeName = (name: string) => name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'project';

export async function exportKicadProject(project: ProjectDocument, now: number): Promise<Result<KicadExport>> {
  const name = safeName(project.name);
  // Wires first. If KiCad would read them differently, names at every pin say the same without them.
  for (const wires of [true, false]) {
    const { notes, note } = collector();
    const names = nameEverything(project, note);
    const schematic = writeSchematic(project, name, names, wires, note);
    // KiCad's own names for the nets come from reading the sheets, so the board can use the same.
    const first = await readBack([...schematic.files, { path: `${name}.kicad_pro`, text: '{}' }], now);
    if (!first) continue;
    const kicadNames = matchNames(project, names, first);
    if (!kicadNames) continue;
    const board = project.pcb.footprints.length || project.pcb.outline.length ? writeBoard(project, name, names, kicadNames, note) : null;
    const files = [
      { path: `${name}.kicad_pro`, text: writeSettings(project, name, kicadNames) },
      ...schematic.files,
      ...(board ? [{ path: `${name}.kicad_pcb`, text: board }] : []),
      ...writeLibraries(project, name, schematic.library, note),
    ];
    const again = await readBack(files.filter((f) => /\.kicad_(pro|sch|pcb)$/.test(f.path)), now);
    if (!again || !matchNames(project, names, again)) continue;
    if (board && (again.project.pcb.footprints.length < project.pcb.footprints.length || again.project.pcb.tracks.length !== project.pcb.tracks.length || again.project.pcb.vias.length !== project.pcb.vias.length)) continue;
    if (!wires) note('Drawing', 'changed', 'Drawn as it is here, KiCad would have joined different pins. So the wires were left out, and each pin carries its net’s name instead.');
    listWhatStays(project, note);
    return ok({ files, notes });
  }
  return err('The files would not mean the same circuit in KiCad, so none were made. KiCad joins pins that lie on the same spot, so look for parts drawn on top of each other and move them apart.');
}

async function readBack(files: readonly { path: string; text: string }[], now: number): Promise<KicadImport | null> {
  const result = await readKicadProject(files.map((f) => ({ path: f.path, data: new TextEncoder().encode(f.text) })), now);
  return result.ok && result.value.kind === 'done' ? result.value.result : null;
}

// ── Names ─────────────────────────────────────────────────────────────────

interface Names {
  net: Map<string, string>;
  part: Map<string, string>;
}
function nameEverything(project: ProjectDocument, note: Note): Names {
  const unique = (wanted: string, taken: Set<string>) => {
    let next = wanted;
    for (let i = 2; taken.has(next); i++) next = `${wanted}_${i}`;
    taken.add(next);
    return next;
  };
  const net = new Map<string, string>();
  const nets = new Set<string>();
  for (const n of project.connectivity.nets) {
    let name = n.name.trim().replace(/[\r\n\t"]+/g, ' ').replace(/^~([\w+-]+)$/, '~{$1}').replaceAll('/', '{slash}');
    // KiCad would take these for a bundle of nets.
    if (busMembers(name, new Map())) name = name.replace(/[[\]{}]/g, '_');
    name = unique(name, nets);
    if (name.replaceAll('{slash}', '/').replace(/^~\{(.*)\}$/, '~$1') !== n.name) note(n.name, 'changed', `The net is called ${name} in the files.`);
    net.set(n.id, name);
  }
  const part = new Map<string, string>();
  const used = new Set(project.components.map((c) => c.reference));
  for (const c of project.components) {
    // KiCad takes a reference without a number for one that is still to be given.
    let name = c.reference.replace(/[\s"/\\:]+/g, '_').replace(/^#/, '_');
    if (!/\d$/.test(name)) name += '1';
    if (name !== c.reference) {
      name = unique(name, used);
      note(c.reference, 'changed', `The part is called ${name} in the files.`);
    }
    part.set(c.id, name);
  }
  return { net, part };
}

/** KiCad's full name for each net, or null when the files join other pins than the project does. */
function matchNames(project: ProjectDocument, names: Names, { project: read, netNames }: KicadImport): Map<string, string> | null {
  const pads = (doc: ProjectDocument, nameOf: (c: ComponentInstance) => string) => {
    const definitions = new Map(doc.definitions.map((d) => [d.id, d]));
    const parts = new Map(doc.components.map((c) => [c.id, c]));
    return doc.connectivity.nets.map((n) => ({
      net: n,
      pins: n.pins.flatMap((p) => {
        const c = parts.get(p.componentId)!;
        const d = definitions.get(c.definitionId)!;
        const pin = d.pins.find((x) => x.id === p.pinId)!;
        return padNumbersOf(pin, packageOf(d, c.packageId)).map((pad) => `${nameOf(c)} ${pad}`);
      }).sort(),
    }));
  };
  const mine = pads(project, (c) => names.part.get(c.id)!).filter((n) => n.pins.length > 1);
  const theirs = pads(read, (c) => c.reference).filter((n) => n.pins.length > 1);
  const byPins = new Map(theirs.map((t) => [t.pins.join('|'), t.net]));
  if (mine.length !== theirs.length || !mine.every((m) => byPins.has(m.pins.join('|')))) return null;
  const full = new Map(mine.map((m) => { const net = byPins.get(m.pins.join('|'))!; return [m.net.id, netNames[net.id] ?? net.name]; }));
  // A named net with fewer pins is still found by its name.
  const byName = new Map(read.connectivity.nets.map((n) => [n.name, netNames[n.id]]));
  for (const n of project.connectivity.nets) if (!full.has(n.id)) full.set(n.id, byName.get(n.name) ?? names.net.get(n.id)!);
  return full;
}

// ── Schematic ─────────────────────────────────────────────────────────────

interface LibraryEntry {
  name: string;
  definition: ComponentDefinition;
  shape: SymbolShape;
  packageId: string | undefined;
}

function writeSchematic(project: ProjectDocument, projectName: string, names: Names, wires: boolean, note: Note): { files: { path: string; text: string }[]; library: LibraryEntry[] } {
  const index = sheetIndex(project);
  const { sheets } = project.schematic;
  const library = new Map<string, LibraryEntry>();
  const taken = new Set<string>();
  const entryOf = (component: ComponentInstance): LibraryEntry => {
    const definition = index.definition(component.id)!;
    // Packages that reach pads differently need a symbol each, because KiCad ties a pin to a pad by its number.
    const key = `${definition.id} ${JSON.stringify(packageOf(definition, component.packageId)?.pads ?? null)}`;
    const before = library.get(key);
    if (before) return before;
    const base = definition.name.replace(/[/:"\\{}]+/g, '_').trim() || 'Part';
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
    taken.add(name);
    const entry = { name, definition, shape: symbolFor(project, definition), packageId: component.packageId };
    library.set(key, entry);
    return entry;
  };

  // Parts that were never drawn need a place in KiCad, or they would not exist there.
  const drawnUnits = new Set(sheets.flatMap((s) => s.symbols.map((x) => `${x.componentId}/${x.unit}`)));
  const undrawn = project.components.flatMap((c) => {
    const shape = index.shape(c.id);
    const units = [...new Set((shape?.pins.length ? shape.pins : [{ unit: 1 }]).map((p) => p.unit))].sort((x, y) => x - y);
    return units.filter((u) => !drawnUnits.has(`${c.id}/${u}`)).map((unit) => ({ component: c, unit, shape: shape! }));
  });
  const all: SchematicSheet[] = sheets.map((s) => ({ ...s }));
  if (undrawn.length) {
    let sheetName = 'Not drawn';
    for (let i = 2; all.some((s) => s.name === sheetName); i++) sheetName = `Not drawn ${i}`;
    let [x, y, row] = [mm(50.8), mm(50.8), 0];
    const symbols: PlacedSymbol[] = undrawn.map(({ component, unit, shape }) => {
      const box = boxOf([{ x: 0, y: 0 }, ...shape.pins.filter((p) => p.unit === unit).map((p) => p.position)])!;
      const grid = (n: number) => Math.ceil(n / mm(2.54)) * mm(2.54);
      const [w, h] = [grid(box.maxX - box.minX) + mm(50.8), grid(box.maxY - box.minY) + mm(15.24)];
      if (x + w > mm(550)) [x, y, row] = [mm(50.8), y + row, 0];
      const position = { x: x + grid(-box.minX), y: y + grid(-box.minY) };
      x += w;
      row = Math.max(row, h);
      return { id: `undrawn-${component.id}-${unit}`, componentId: component.id, unit, position, rotation: 0, mirrored: false };
    });
    all.push({ id: 'undrawn', name: sheetName, symbols, wires: [], labels: [] });
    note(sheetName, 'changed', `${undrawn.length} part${undrawn.length === 1 ? '' : 's'} not drawn here ${undrawn.length === 1 ? 'is' : 'are'} on a sheet of ${undrawn.length === 1 ? 'its' : 'their'} own, with a name on every pin.`);
  }
  // KiCad has one first sheet. Any other top sheet goes inside it.
  const root = all.find((s) => s.parentId === undefined)!;
  const strays = all.filter((s) => s !== root && s.parentId === undefined);
  if (strays.length) {
    const reach = boxOf([...root.symbols.map((s) => s.position), ...root.wires.flatMap((w) => w.points), ...root.labels.map((l) => l.position), ...all.filter((s) => s.parentId === root.id && s.block).map((s) => ({ x: s.block!.position.x + s.block!.width, y: s.block!.position.y + s.block!.height }))]);
    strays.forEach((s, i) => {
      s.parentId = root.id;
      s.block = { position: { x: Math.ceil(((reach?.maxX ?? 0) + mm(30)) / mm(2.54)) * mm(2.54), y: Math.ceil((reach?.minY ?? 0) / mm(2.54)) * mm(2.54) + i * mm(25.4) }, width: mm(38.1), height: mm(12.7) };
    });
    if (strays.some((s) => s.id !== 'undrawn')) note('Sheets', 'changed', `KiCad has one first sheet. These became sheets inside ${root.name}: ${strays.filter((s) => s.id !== 'undrawn').map((s) => s.name).join(', ')}.`);
  }
  const doc: ProjectDocument = { ...project, schematic: { sheets: wires ? all : all.map((s) => ({ ...s, wires: [], junctions: [], labels: s.labels.filter((l) => l.scope === 'sheet' && l.port) })) } };

  const signs = nameIslands(doc);
  const paths = new Map<string, string>();
  const pathOf = (s: SchematicSheet): string => {
    const known = paths.get(s.id);
    if (known) return known;
    const path = s === root || s.parentId === undefined ? `/${uuidFor(`file ${s.id}`)}` : `${pathOf(all.find((p) => p.id === s.parentId)!)}/${uuidFor(`sheet ${s.id}`)}`;
    paths.set(s.id, path);
    return path;
  };
  const fileNames = new Map<string, string>();
  for (const s of all) {
    const base = s === root ? projectName : `${projectName}-${safeName(s.name)}`;
    let file = `${base}.kicad_sch`;
    for (let i = 2; [...fileNames.values()].some((f) => f.toLowerCase() === file.toLowerCase()); i++) file = `${base}-${i}.kicad_sch`;
    fileNames.set(s.id, file);
  }

  const hasBuses = all.some((s) => s.buses?.length);
  if (hasBuses) note('Buses', 'left_out', 'Bus lines were not written. Every net that ran in them has its own name.');
  let powerCount = 0;
  const files = doc.schematic.sheets.map((s) => {
    const inner = all.filter((c) => c.parentId === s.id && c.block);
    const everything = [...s.symbols.map((x) => x.position), ...s.symbols.flatMap((x) => pinSpots(x, index.shape(x.componentId)!).map((p) => p.position)), ...s.wires.flatMap((w) => w.points), ...s.labels.map((l) => l.position), ...(s.powers ?? []).map((p) => p.position), ...inner.flatMap((c) => [c.block!.position, { x: c.block!.position.x + c.block!.width, y: c.block!.position.y + c.block!.height }])];
    const box = boxOf(everything) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    // A KiCad page starts at its corner. Shifting by whole grid steps keeps pins and wires together.
    const step = SHEET_GRID * 2;
    const shift = { x: box.minX < mm(5) ? Math.ceil((mm(25.4) - box.minX) / step) * step : 0, y: box.minY < mm(5) ? Math.ceil((mm(25.4) - box.minY) / step) * step : 0 };
    const at = (p: Point): Point => ({ x: p.x + shift.x, y: p.y + shift.y });
    const [width, height] = [box.maxX + shift.x + mm(25.4), box.maxY + shift.y + mm(25.4)];
    const paper = ([['A4', 297, 210], ['A3', 420, 297], ['A2', 594, 420], ['A1', 841, 594], ['A0', 1189, 841]] as const).find(([, w, h]) => width <= mm(w) && height <= mm(h));
    const body: SExpr[][] = [];
    const lib = new Map<string, SExpr[]>();
    const spot = (p: Point, angle?: number): SExpr[] => [...xy('at', at(p)), ...(angle === undefined ? [] : [a(angle)])];

    for (const placed of s.symbols) {
      const component = index.component(placed.componentId)!;
      const entry = entryOf(component);
      const fullName = `${projectName}:${entry.name}`;
      const chosen = packageOf(entry.definition, component.packageId);
      const pads = (pin: ComponentDefinition['pins'][number]) => padNumbersOf(pin, chosen);
      if (!lib.has(fullName)) lib.set(fullName, writeSymbol(entry.name, entry.definition, entry.shape, projectName, { fullName, padsOf: pads }));
      const reference = names.part.get(component.id)!;
      const pinBox = boxOf([placed.position, ...pinSpots(placed, entry.shape).map((p) => p.position)])!;
      const field = (key: string, text: string, y: number, hide: boolean) => node('property', key, text, spot({ x: placed.position.x, y }, 0), font(undefined, hide));
      const footprint = footprintNameOf(project, component, projectName);
      const id = `symbol ${placed.id}`;
      body.push(
        node(
          'symbol',
          node('lib_id', fullName),
          // KiCad turns first and mirrors after, so a mirrored turn runs the other way.
          spot(placed.position, placed.mirrored ? (360 - placed.rotation) % 360 : placed.rotation),
          ...(placed.mirrored ? [node('mirror', a('y'))] : []),
          node('unit', a(placed.unit)),
          node('exclude_from_sim', a('no')),
          node('in_bom', a('yes')),
          node('on_board', a(component.offBoard ? 'no' : 'yes')),
          node('dnp', a(component.doNotPopulate ? 'yes' : 'no')),
          uuid(id),
          field('Reference', reference, pinBox.minY - mm(2.54), false),
          field('Value', component.value || entry.definition.name, pinBox.maxY + mm(2.54), false),
          field('Footprint', footprint ?? '', placed.position.y, true),
          field('Datasheet', entry.definition.datasheets?.[0]?.url ?? '', placed.position.y, true),
          ...Object.entries(component.parameters).filter(([key]) => !['Reference', 'Value', 'Footprint', 'Datasheet', 'Description'].includes(key)).map(([key, text]) => field(key, text, placed.position.y, true)),
          node('instances', node('project', projectName, node('path', pathOf(s), node('reference', reference), node('unit', a(placed.unit))))),
        ),
      );
    }
    for (const w of s.wires) {
      w.points.slice(1).forEach((to, i) => {
        const from = w.points[i]!;
        // Things on the same spot are joined in KiCad without a wire.
        if (from.x !== to.x || from.y !== to.y) body.push(node('wire', node('pts', xy('xy', at(from)), xy('xy', at(to))), stroke(), uuid(`wire ${w.id} ${i}`)));
      });
    }
    for (const j of s.junctions ?? []) if (!j.open) body.push(node('junction', spot(j.position), node('diameter', a(0)), node('color', a(0), a(0), a(0), a(0)), uuid(`junction ${j.id}`)));
    const label = (netId: string, position: Point, rotation: number, id: string, kind: 'label' | 'global_label' | 'hierarchical_label') => {
      const justify = node('justify', a(rotation === 180 || rotation === 270 ? 'right' : 'left'), ...(kind === 'label' ? [a('bottom')] : []));
      body.push(node(kind, names.net.get(netId)!, ...(kind === 'label' ? [] : [node('shape', a('passive'))]), spot(position, rotation), [...font(), justify], uuid(`label ${id}`)));
    };
    for (const l of s.labels) {
      const wide = signs.global.has(l.netId);
      const port = l.scope === 'sheet' && l.port !== undefined && all.some((x) => x.id === s.id && x.block);
      if (port) label(l.netId, l.position, l.rotation ?? 0, l.id, 'hierarchical_label');
      if (!port || wide) label(l.netId, l.position, l.rotation ?? 0, `${l.id} name`, wide || l.scope === 'global' ? 'global_label' : 'label');
    }
    for (const { netId, position, rotation, id } of signs.added.get(s.id) ?? []) label(netId, position, rotation, id, signs.global.has(netId) ? 'global_label' : 'label');
    for (const p of s.powers ?? []) {
      const net = names.net.get(p.netId)!;
      const symbolName = `${p.style === 'power' ? 'PWR' : 'GND'}_${net.replace(/[^A-Za-z0-9_+.-]+/g, '_')}`;
      const fullName = `${projectName}:${symbolName}`;
      if (!lib.has(fullName)) lib.set(fullName, powerSymbol(symbolName, fullName, net, p.style));
      const reference = `#PWR${String(++powerCount).padStart(3, '0')}`;
      const field = (key: string, text: string, hide: boolean) => node('property', key, text, spot({ x: p.position.x, y: p.position.y + ((p.style === 'power') === (p.rotation < 180) ? -1 : 1) * mm(3.81) }, 0), font(undefined, hide));
      body.push(
        node('symbol', node('lib_id', fullName), spot(p.position, p.rotation === 180 ? 180 : 0), node('unit', a(1)), node('exclude_from_sim', a('no')), node('in_bom', a('no')), node('on_board', a('no')), node('dnp', a('no')), uuid(`power ${p.id}`), field('Reference', reference, true), field('Value', net, false), field('Footprint', '', true), field('Datasheet', '', true), node('instances', node('project', projectName, node('path', pathOf(s), node('reference', reference), node('unit', a(1)))))),
      );
    }
    for (const m of s.noConnects ?? []) {
      const placed = s.symbols.find((x) => x.id === m.symbolId);
      const where = placed && pinSpots(placed, index.shape(placed.componentId)!).find((p) => p.pinId === m.pinId);
      if (where) body.push(node('no_connect', spot(where.position), uuid(`no connect ${m.id}`)));
    }
    inner.forEach((child, i) => {
      const { position, width: w, height: h } = child.block!;
      const childDoc = doc.schematic.sheets.find((x) => x.id === child.id)!;
      const pins = childDoc.labels.flatMap((l) => {
        if (l.scope !== 'sheet' || !l.port) return [];
        const { side, offset } = l.port;
        const p = side === 'left' || side === 'right' ? { x: position.x + (side === 'right' ? w : 0), y: position.y + offset } : { x: position.x + offset, y: position.y + (side === 'bottom' ? h : 0) };
        return [node('pin', names.net.get(l.netId)!, a('passive'), spot(p, { right: 0, top: 90, left: 180, bottom: 270 }[side]), [...font(), node('justify', a(side === 'right' || side === 'top' ? 'right' : 'left'))], uuid(`sheet pin ${l.id}`))];
      });
      // KiCad does not allow two connections of one name on a block.
      const single = [...new Map(pins.map((p) => [textOf(p[1]), p])).values()];
      const field = (key: string, text: string, y: number) => node('property', key, text, spot({ x: position.x, y }, 0), [...font(), node('justify', a('left'), a('bottom'))]);
      body.push(
        node('sheet', spot(position), node('size', mmOf(w), mmOf(h)), stroke(), node('fill', node('color', a(0), a(0), a(0), a('0.0000'))), uuid(`sheet ${child.id}`), field('Sheetname', child.name, position.y - mm(0.7)), field('Sheetfile', fileNames.get(child.id)!, position.y + h + mm(1.8)), ...single, node('instances', node('project', projectName, node('path', pathOf(s), node('page', String(i + 2)))))),
      );
    });

    const text = fileText(
      node(
        'kicad_sch',
        node('version', a(SCHEMATIC_VERSION)),
        ...GENERATOR,
        uuid(`file ${s.id}`),
        paper ? node('paper', paper[0]) : node('paper', 'User', mmOf(Math.ceil(width / mm(10)) * mm(10)), mmOf(Math.ceil(height / mm(10)) * mm(10))),
        ...(s.id === root.id ? [node('title_block', node('title', project.name), node('comment', a(1), 'Exported from CircuitForge'))] : []),
        node('lib_symbols', ...lib.values()),
        ...body,
        ...(s.id === root.id ? [node('sheet_instances', node('path', '/', node('page', '1')))] : []),
      ),
    );
    return { path: fileNames.get(s.id)!, text };
  });
  return { files, library: [...library.values()] };
}

/**
 * Finds what is joined here without a wire: KiCad needs the same name on each
 * separate piece. Returns names to add, and the nets that need theirs on more than one sheet.
 */
function nameIslands(doc: ProjectDocument): { added: Map<string, { netId: string; position: Point; rotation: number; id: string }[]>; global: Set<string> } {
  const index = sheetIndex(doc);
  const added = new Map<string, { netId: string; position: Point; rotation: number; id: string }[]>();
  const global = new Set<string>();
  // Where each point can carry a name.
  const places = new Map<string, { sheetId: string; position: Point; rotation: number }>();
  for (const s of doc.schematic.sheets) {
    for (const placed of s.symbols) {
      for (const p of pinSpots(placed, index.shape(placed.componentId)!)) {
        const key = pinKey(placed.componentId, p.pinId);
        if (!places.has(key)) places.set(key, { sheetId: s.id, position: p.position, rotation: p.out.x < 0 ? 180 : p.out.y < 0 ? 90 : p.out.y > 0 ? 270 : 0 });
      }
    }
    for (const j of s.junctions ?? []) places.set(itemKey(j.id), { sheetId: s.id, position: j.position, rotation: 0 });
    for (const l of s.labels) places.set(itemKey(l.id), { sheetId: s.id, position: l.position, rotation: l.rotation ?? 0 });
    for (const p of s.powers ?? []) places.set(itemKey(p.id), { sheetId: s.id, position: p.position, rotation: 0 });
  }
  const signs = new Map<string, Set<string>>();
  for (const s of doc.schematic.sheets) for (const i of [...s.labels, ...(s.powers ?? [])]) signs.set(i.netId, (signs.get(i.netId) ?? new Set()).add(itemKey(i.id)));
  for (const net of doc.connectivity.nets) {
    const islands = wireIslands(doc, net.id);
    const wired = new Set(islands.flatMap((i) => [...i]));
    for (const p of net.pins) if (!wired.has(pinKey(p.componentId, p.pinId))) islands.push(new Set([pinKey(p.componentId, p.pinId)]));
    const named = signs.get(net.id) ?? new Set<string>();
    for (const sign of named) if (!wired.has(sign)) islands.push(new Set([sign]));
    const sheetsOf = (island: Set<string>) => new Set([...island].flatMap((n) => places.get(n)?.sheetId ?? []));
    // One piece on one sheet needs no name. A piece that crosses into another sheet does so through its block.
    if (islands.length < 2) continue;
    if (new Set(islands.flatMap((i) => [...sheetsOf(i)])).size > 1) global.add(net.id);
    islands.forEach((island, i) => {
      if ([...island].some((n) => named.has(n))) return;
      const place = [...island].flatMap((n) => places.get(n) ?? [])[0];
      if (place) added.set(place.sheetId, [...(added.get(place.sheetId) ?? []), { netId: net.id, position: place.position, rotation: place.rotation, id: `${net.id} ${i}` }]);
    });
  }
  return { added, global };
}

function powerSymbol(name: string, fullName: string, net: string, style: 'power' | 'ground'): SExpr[] {
  const line = (...points: [number, number][]) => node('polyline', node('pts', ...points.map(([x, y]) => node('xy', a(x), a(y)))), stroke(), node('fill', node('type', a('none'))));
  const field = (key: string, text: string, y: number, hide: boolean) => node('property', key, text, node('at', a(0), a(y), a(0)), font(undefined, hide));
  const up = style === 'power';
  return node(
    'symbol',
    fullName,
    node('power'),
    node('pin_numbers', a('hide')),
    node('pin_names', node('offset', a(0)), a('hide')),
    node('exclude_from_sim', a('no')),
    node('in_bom', a('yes')),
    node('on_board', a('yes')),
    field('Reference', '#PWR', up ? -3.81 : -6.35, true),
    field('Value', net, up ? 3.81 : -3.81, false),
    field('Footprint', '', 0, true),
    field('Datasheet', '', 0, true),
    node('symbol', `${name}_0_1`, ...(up ? [line([0, 0], [0, 1.8]), line([-1.2, 1.8], [1.2, 1.8])] : [line([0, 0], [0, -1.3]), line([-1.3, -1.3], [1.3, -1.3]), line([-0.8, -1.8], [0.8, -1.8]), line([-0.3, -2.3], [0.3, -2.3])])),
    node('symbol', `${name}_1_1`, node('pin', a('power_in'), a('line'), node('at', a(0), a(0), a(up ? 90 : 270)), node('length', a(0)), node('name', net, font()), node('number', '1', font()))),
  );
}

// ── Libraries ─────────────────────────────────────────────────────────────

const holeFootprint = (diameter: number) => `MountingHole_${Number((diameter / 1e6).toFixed(3))}mm`;
/** Each footprint's name in the project's own library. */
function footprintFiles(project: ProjectDocument): Map<string, string> {
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const f of project.shapes.footprints) {
    const base = kicadFootprintName(f.name);
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}_${i}`;
    taken.add(name.toLowerCase());
    names.set(f.id, name);
  }
  return names;
}
function footprintNameOf(project: ProjectDocument, component: ComponentInstance, library: string): string | undefined {
  const definition = project.definitions.find((d) => d.id === component.definitionId);
  const ref = definition && footprintRefOf(definition, component);
  if (ref === undefined) return undefined;
  const own = footprintFiles(project).get(ref);
  return own ? `${library}:${own}` : ref;
}

function writeLibraries(project: ProjectDocument, name: string, library: readonly LibraryEntry[], note: Note): { path: string; text: string }[] {
  const symbols = library.map((entry) => {
    const chosen = packageOf(entry.definition, entry.packageId);
    return writeSymbol(entry.name, entry.definition, entry.shape, name, { fullName: entry.name, padsOf: (pin) => padNumbersOf(pin, chosen) });
  });
  const files = footprintFiles(project);
  const footprints = project.shapes.footprints.map((f) => {
    const written = exportFootprint(f, files.get(f.id)!);
    for (const n of written.notes) if (n.level !== 'left_out') note(n.item, n.level, n.message);
    return { path: `${name}.pretty/${files.get(f.id)!}.kicad_mod`, text: written.text };
  });
  for (const diameter of new Set(project.mechanical.mountingHoles.map((h) => h.diameter))) {
    const pad = { id: 'hole', number: '', shape: 'circle' as const, mount: 'through_hole' as const, position: { x: 0, y: 0 }, width: diameter, height: diameter, rotation: 0, drill: diameter, plated: false, mask: true, paste: false };
    footprints.push({ path: `${name}.pretty/${holeFootprint(diameter)}.kicad_mod`, text: exportFootprint({ id: 'hole', version: 1, name: holeFootprint(diameter), source: 'builtin', pads: [pad] }).text });
  }
  const table = (kind: 'sym' | 'fp', file: string) => `${writeSExpr(node(`${kind}_lib_table`, node('version', a(7)), node('lib', node('name', name), node('type', 'KiCad'), node('uri', `\${KIPRJMOD}/${file}`), node('options', ''), node('descr', ''))))}\n`;
  return [
    ...(symbols.length ? [{ path: `${name}.kicad_sym`, text: fileText(node('kicad_symbol_lib', node('version', a(SCHEMATIC_VERSION)), ...GENERATOR, ...symbols)) }, { path: 'sym-lib-table', text: table('sym', `${name}.kicad_sym`) }] : []),
    ...(footprints.length ? [...footprints, { path: 'fp-lib-table', text: table('fp', `${name}.pretty`) }] : []),
  ];
}

// ── Board ─────────────────────────────────────────────────────────────────

const TECH_LAYERS: readonly [number, string, string?][] = [
  [32, 'B.Adhes', 'B.Adhesive'], [33, 'F.Adhes', 'F.Adhesive'], [34, 'B.Paste'], [35, 'F.Paste'], [36, 'B.SilkS', 'B.Silkscreen'], [37, 'F.SilkS', 'F.Silkscreen'], [38, 'B.Mask'], [39, 'F.Mask'],
  [40, 'Dwgs.User', 'User.Drawings'], [41, 'Cmts.User', 'User.Comments'], [44, 'Edge.Cuts'], [45, 'Margin'], [46, 'B.CrtYd', 'B.Courtyard'], [47, 'F.CrtYd', 'F.Courtyard'], [48, 'B.Fab'], [49, 'F.Fab'],
];

function writeBoard(project: ProjectDocument, name: string, names: Names, kicadNames: ReadonlyMap<string, string>, note: Note): string {
  const { pcb, connectivity, definitions, components, shapes, mechanical } = project;
  const count = countCopperLayers(pcb);
  const coppers = pcb.layers.filter((l) => l.kind === 'copper');
  const layerName = (id: string) => {
    const at = coppers.findIndex((l) => l.id === id);
    return at === 0 ? 'F.Cu' : at === count - 1 ? 'B.Cu' : `In${at}.Cu`;
  };
  // Names as KiCad gives them, so that updating the board from the schematic changes nothing.
  const nets = connectivity.nets.map((n, i) => ({ id: n.id, number: i + 1, name: fullNetName(kicadNames.get(n.id), n.name) }));
  const netOf = new Map(nets.map((n) => [n.id, n]));
  const net = (id: string) => node('net', a(netOf.get(id)?.number ?? 0));
  const files = footprintFiles(project);
  const symbolPath = pathsOfParts(project);

  const footprints = pcb.footprints.flatMap((placed) => {
    const component = components.find((c) => c.id === placed.componentId);
    const definition = definitions.find((d) => d.id === component?.definitionId);
    const shape = definition && component && shapes.footprints.find((f) => f.id === footprintRefOf(definition, component));
    if (!component || !definition || !shape) return [];
    const back = placed.side === 'back';
    // This app turns a part over side to side, and KiCad top to bottom: half a turn apart.
    const angle = (((back ? placed.rotation - 180 : placed.rotation) % 360) + 360) % 360;
    const pins = pinsByPad(definition, packageOf(definition, component.packageId));
    const netOfPad = (number: string) => {
      const pin = pins.get(number);
      const found = pin && connectivity.nets.find((n) => n.pins.some((p) => p.componentId === component.id && p.pinId === pin.id));
      return found && netOf.get(found.id);
    };
    const { drawings, pads } = footprintBody(shape, note);
    const path = symbolPath.get(component.id);
    const text = (key: string, content: string, y: number, layer: string) => node('property', key, content, node('at', a(0), a(back ? -y : y), a(angle)), node('layer', back ? layer.replace('F.', 'B.') : layer), uuid(`${key} ${placed.id}`), back ? [...font(1_000_000), node('justify', a('mirror'))] : font(1_000_000));
    const reach = Math.max(1, ...shape.pads.map((p) => (Math.abs(p.position.y) + p.height / 2) / 1e6)) + 1.2;
    return [
      node(
        'footprint',
        `${name}:${files.get(shape.id)!}`,
        node('layer', back ? 'B.Cu' : 'F.Cu'),
        ...(placed.locked ? [node('locked', a('yes'))] : []),
        uuid(`footprint ${placed.id}`),
        [...xy('at', placed.position), a(angle)],
        text('Reference', names.part.get(component.id)!, -reach, 'F.SilkS'),
        text('Value', component.value || definition.name, reach, 'F.Fab'),
        ...(path === undefined ? [] : [node('path', path)]),
        node('attr', a(shape.pads.some((p) => p.mount === 'through_hole' && p.plated !== false) ? 'through_hole' : 'smd'), ...(component.doNotPopulate ? [a('dnp')] : [])),
        ...drawings.map((d) => turnOver(d, angle, back)),
        ...pads.map((p, i) => {
          const found = netOfPad(textOf(p[1]) ?? '');
          return [...turnOver(p, angle, back), ...(found ? [node('net', a(found.number), found.name)] : []), uuid(`pad ${placed.id} ${i}`)];
        }),
      ),
    ];
  });
  const taken = new Set(names.part.values());
  let holeNumber = 1;
  const holeName = () => {
    while (taken.has(`H${holeNumber}`)) holeNumber++;
    return `H${holeNumber++}`;
  };
  const holes = mechanical.mountingHoles.map((h) =>
    node('footprint', `${name}:${holeFootprint(h.diameter)}`, node('layer', 'F.Cu'), uuid(`hole ${h.id}`), [...xy('at', h.position)], node('property', 'Reference', holeName(), node('at', a(0), a(0), a(0)), node('layer', 'F.Fab'), uuid(`hole name ${h.id}`), font(1_000_000)), node('property', 'Value', holeFootprint(h.diameter), node('at', a(0), a(0), a(0)), node('layer', 'F.Fab'), node('hide', a('yes')), uuid(`hole value ${h.id}`), font(1_000_000)), node('attr', a('board_only'), a('exclude_from_pos_files'), a('exclude_from_bom')), node('pad', '', a('np_thru_hole'), a('circle'), node('at', a(0), a(0)), node('size', mmOf(h.diameter), mmOf(h.diameter)), node('drill', mmOf(h.diameter)), node('layers', '*.Cu', '*.Mask'), uuid(`hole pad ${h.id}`))),
  );
  if (holes.length) note('Mounting holes', 'changed', 'Mounting holes are written as footprints that are on the board only.');
  const edge = cutOutline(pcb).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  const stackup = stackupOf(pcb);
  const look = pcb.appearance;
  const mask = look ? [node('color', look.mask[0]!.toUpperCase() + look.mask.slice(1))] : [];
  const setup = node(
    'setup',
    ...(stackup.stated
      ? [
          node(
            'stackup',
            node('layer', 'F.Mask', node('type', 'Top Solder Mask'), ...mask),
            ...stackup.copper.flatMap((thickness, i) => [
              node('layer', i === 0 ? 'F.Cu' : i === count - 1 ? 'B.Cu' : `In${i}.Cu`, node('type', 'copper'), node('thickness', mmOf(thickness))),
              ...(stackup.dielectrics[i] ? [node('layer', `dielectric ${i + 1}`, node('type', stackup.dielectrics[i]!.kind), node('thickness', mmOf(stackup.dielectrics[i]!.thickness)))] : []),
            ]),
            node('layer', 'B.Mask', node('type', 'Bottom Solder Mask'), ...mask),
            node('copper_finish', { enig: 'ENIG', hasl: 'HAL SnPb', lead_free_hasl: 'HAL lead-free' }[look?.finish ?? 'enig']),
          ),
        ]
      : []),
    node('pad_to_mask_clearance', a(0)),
  );
  const unset = (['via_diameter', 'annular_ring', 'hole_spacing', 'hole_clearance'] as const).filter((k) => limitFor(project, k, { netId: null, netClass: undefined, layerIds: [] }) === null);
  if (pcb.vias.length && unset.length) note('Board limits', 'changed', `Nobody has set a limit for ${unset.map((k) => LIMIT_WORDS[k].label.toLowerCase()).join(', ')}. KiCad uses its own there, so its rule check can list vias that were made to other limits.`);
  if (pcb.zones.length) note('Copper areas', 'changed', 'Copper areas are written without their fill. Press B in KiCad’s board editor to fill them.');
  const classes = new Map(connectivity.netClasses.map((c) => [c.id, c]));
  return fileText(
    node(
      'kicad_pcb',
      node('version', a(BOARD_VERSION)),
      ...GENERATOR,
      node('general', node('thickness', mmOf(pcb.thickness)), node('legacy_teardrops', a('no'))),
      node('paper', 'A4'),
      node('title_block', node('title', project.name)),
      node('layers', ...coppers.map((l, i) => [a(i === count - 1 ? 31 : i), layerName(l.id), a('signal')]), ...TECH_LAYERS.map(([number, layer, shown]) => [a(number), layer, a('user'), ...(shown ? [shown] : [])])),
      setup,
      node('net', a(0), ''),
      ...nets.map((n) => node('net', a(n.number), n.name)),
      ...footprints,
      ...holes,
      ...edge.map((p, i) => node('gr_line', xy('start', p), xy('end', edge[(i + 1) % edge.length]!), stroke(50_000), node('layer', 'Edge.Cuts'), uuid(`edge ${i}`))),
      ...pcb.tracks.map((t) => node('segment', xy('start', t.start), xy('end', t.end), node('width', mmOf(t.width)), node('layer', layerName(t.layerId)), net(t.netId), uuid(`track ${t.id}`))),
      ...pcb.vias.map((v) => node('via', xy('at', v.position), node('size', mmOf(v.diameter)), node('drill', mmOf(v.drill)), node('layers', 'F.Cu', 'B.Cu'), net(v.netId), uuid(`via ${v.id}`))),
      ...pcb.zones.map((z) =>
        node('zone', net(z.netId), node('net_name', netOf.get(z.netId)?.name ?? ''), node('layer', layerName(z.layerId)), uuid(`zone ${z.id}`), node('hatch', a('edge'), a(0.5)), node('connect_pads', node('clearance', mmOf(Math.max(pcb.designRules.minClearance, classes.get(connectivity.nets.find((n) => n.id === z.netId)?.netClassId ?? '')?.clearance ?? 0)))), node('min_thickness', a(0.25)), node('fill', node('thermal_gap', a(0.5)), node('thermal_bridge_width', a(0.5))), node('polygon', node('pts', ...z.outline.map((p) => xy('xy', p))))),
      ),
    ),
  );
}
const fullNetName = (read: string | undefined, own: string): string => read ?? own;

/** KiCad's path from the first sheet to each part's first symbol, without the first sheet itself. */
function pathsOfParts(project: ProjectDocument): Map<string, string> {
  const paths = new Map<string, string>();
  const { sheets } = project.schematic;
  const root = sheets.find((s) => s.parentId === undefined)!;
  const pathOf = (s: SchematicSheet): string => (s === root ? '' : `${s.parentId === undefined ? '' : pathOf(sheets.find((p) => p.id === s.parentId)!)}/${uuidFor(`sheet ${s.id}`)}`);
  for (const s of sheets) for (const x of [...s.symbols].sort((p, q) => p.unit - q.unit)) if (!paths.has(x.componentId)) paths.set(x.componentId, `${pathOf(s)}/${uuidFor(`symbol ${x.id}`)}`);
  for (const c of project.components) if (!paths.has(c.id)) paths.set(c.id, `/${uuidFor('sheet undrawn')}/${uuidFor(`symbol undrawn-${c.id}-1`)}`);
  return paths;
}

const swap = (e: SExpr): SExpr => (typeof e === 'string' && /^[FB]\.\w+$/.test(e) ? (e[0] === 'F' ? 'B' : 'F') + e.slice(1) : e);
/** A library footprint's pad or drawing as KiCad writes it on a board: turned, and flipped top to bottom on the back. */
function turnOver(item: SExpr[], angle: number, back: boolean): SExpr[] {
  const turns = ['pad', 'fp_text'].includes(tagOf(item) ?? '');
  const visit = (e: SExpr, depth: number): SExpr => {
    if (!Array.isArray(e)) return back ? swap(e) : e;
    const tag = tagOf(e) ?? '';
    if (depth > 0 && ['at', 'start', 'mid', 'end', 'center', 'xy', 'offset'].includes(tag) && e.length >= 3) {
      const y = back ? new Atom(String(-Number(textOf(e[2])) || 0)) : e[2]!;
      if (tag !== 'at' || !turns) return [e[0]!, e[1]!, y, ...e.slice(3)];
      const own = Number(textOf(e[3]) ?? 0) || 0;
      return [e[0]!, e[1]!, y, a((((back ? angle - own : angle + own) % 360) + 360) % 360)];
    }
    return e.map((x) => visit(x, depth + 1));
  };
  return visit(item, 0) as SExpr[];
}

// ── Settings, and what KiCad has no place for ─────────────────────────────

const KICAD_LIMIT: Record<string, LimitKind> = {
  min_clearance: 'clearance',
  min_track_width: 'track_width',
  min_through_hole_diameter: 'via_drill',
  min_copper_edge_clearance: 'edge_clearance',
  min_via_diameter: 'via_diameter',
  min_via_annular_width: 'annular_ring',
  min_hole_to_hole: 'hole_spacing',
  min_hole_clearance: 'hole_clearance',
};

function writeSettings(project: ProjectDocument, name: string, kicadNames: ReadonlyMap<string, string>): string {
  const { connectivity, pcb } = project;
  const size = (nm: number) => Number((nm / 1e6).toFixed(6));
  const [first, ...others] = connectivity.netClasses;
  const write = (c: typeof first, shown: string, priority: number) => ({ name: shown, priority, clearance: size(c!.clearance), track_width: size(c!.trackWidth), via_diameter: size(c!.viaDiameter), via_drill: size(c!.viaDrill), bus_width: 12, wire_width: 6, line_style: 0, microvia_diameter: 0.3, microvia_drill: 0.1, diff_pair_width: 0.2, diff_pair_gap: 0.25, diff_pair_via_gap: 0.25, pcb_color: 'rgba(0, 0, 0, 0.000)', schematic_color: 'rgba(0, 0, 0, 0.000)' });
  // KiCad's first class is always called Default.
  const shown = new Map(connectivity.netClasses.map((c, i) => [c.id, i === 0 ? 'Default' : c.name === 'Default' ? 'Default 2' : c.name]));
  // What holds for the whole board. KiCad's own figure stands where nobody here has set one.
  const least = (kind: LimitKind) => limitFor(project, kind, { netId: null, netClass: undefined, layerIds: pcb.layers.filter((l) => l.kind === 'copper').map((l) => l.id) })?.minimum;
  const limits = Object.fromEntries(
    Object.entries(KICAD_LIMIT).flatMap(([key, kind]) => {
      const nm = least(kind);
      return nm === undefined ? [] : [[key, size(nm)]];
    }),
  );
  return `${JSON.stringify(
    {
      board: { design_settings: { defaults: {}, rules: limits } },
      meta: { filename: `${name}.kicad_pro`, version: 1 },
      net_settings: {
        classes: [...(first ? [write(first, 'Default', 2147483647)] : []), ...others.map((c, i) => write(c, shown.get(c.id)!, i))],
        meta: { version: 3 },
        netclass_patterns: connectivity.nets.filter((n) => n.netClassId !== first?.id).map((n) => ({ netclass: shown.get(n.netClassId) ?? 'Default', pattern: fullNetName(kicadNames.get(n.id), n.name) })),
      },
      schematic: { meta: { version: 1 } },
      sheets: [],
      text_variables: {},
    },
    null,
    2,
  )}\n`;
}

function listWhatStays(project: ProjectDocument, note: Note): void {
  const d = project.definitions;
  if (d.some((x) => x.characteristics?.length || x.specifications.length)) note('Parts', 'left_out', 'KiCad has no place for ratings and their sources.');
  if (d.some((x) => x.pins.some((p) => p.role || p.voltageRange || p.function || p.direction))) note('Parts', 'left_out', 'KiCad has no place for pin functions, power roles and voltage limits.');
  if (d.some((x) => x.pins.some((p) => p.type === 'open_drain'))) note('Parts', 'changed', 'Open drain pins are written as open collector.');
  if (d.some((x) => x.packages?.some((p) => p.models?.length))) note('Parts', 'left_out', '3D models are not in the files.');
  const { nets, domains, differentialPairs } = project.connectivity;
  if (nets.some((n) => n.nominalVoltage !== undefined || n.voltageRange || n.maxCurrent !== undefined)) note('Nets', 'left_out', 'KiCad has no place for the voltages and currents stated on nets.');
  if (project.guardrails.severities.length) note('Checks', 'left_out', 'Changed severities were not written. KiCad’s checks use its own.');
  if (domains.length || differentialPairs.length) note('Nets', 'left_out', 'Electrical domains and differential pairs were not written.');
  if (project.designRules.some((r) => r.scope !== 'board')) note('Design rules', 'left_out', 'Your rules for single nets, net classes and layers were not written. Limits for the whole board and net classes were.');
  const rest = [project.simulation.setups.length && 'simulation setups', project.faults.length && 'test faults', project.firmware.targets.length && 'firmware', project.manufacturing.jobs.length && 'manufacturing jobs', project.mechanical.enclosure && 'the enclosure'].filter(Boolean);
  if (rest.length) note('Other studios', 'left_out', `KiCad has no place for ${rest.join(', ')}.`);
}
export const EXPORT_VERSIONS = { schematic: SCHEMATIC_VERSION, board: BOARD_VERSION, oldestRead: OLDEST } as const;
